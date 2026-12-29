using System.Net.Http.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>What is decided about an invite before and after the wait for the household.</summary>
[Collection(PostgresGroup.Name)]
public sealed class HouseholdInviteLockTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Accept_AClosedInvite_Returns410_WithoutWaitingForTheHousehold()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var (id, token) = await kit.InviteAsync(ana);
        (await kit.StatusAsync("POST", $"/invites/{id}/revoke", ana)).Should().Be(204);
        await using var other = kit.App.Db();
        await using var transaction = await other.Database.BeginTransactionAsync(Ct);
        await other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.households WHERE owner_user_id = {ana.UserId} FOR UPDATE", Ct);

        var status = await kit.AcceptAsync(bia, token).WaitAsync(TimeSpan.FromSeconds(10), Ct);

        status.Should().Be(410);
    }

    [Fact]
    public async Task AcceptNew_AnInviteOfADeletedHousehold_Returns410_BeforeTheGuestRule()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:AllowGuests", "false"));
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana);
        await using var db = kit.App.Db();
        await db.Database.ExecuteSqlAsync(
            $"UPDATE identity.households SET deleted_at = {kit.App.Time.GetUtcNow()} WHERE owner_user_id = {ana.UserId}", Ct);

        using var request = new HttpRequestMessage(HttpMethod.Post, HouseholdKit.Route + "/invites/accept-new")
        {
            Content = JsonContent.Create(
                new { token, name = "Bia", email = $"{Guid.NewGuid():N}@uniover.test", password = IdentityApp.NewPassword() }),
        };
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        using var response = await kit.App.Client.SendAsync(request, Ct);
        var status = (int)response.StatusCode;

        status.Should().Be(410);
    }

    [Fact]
    public async Task Invite_WhoseEndDatePassesWhileTheHouseholdIsLocked_Returns400_AndCreatesNothing()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var today = DateOnly.FromDateTime(kit.App.Time.GetUtcNow().UtcDateTime);
        await using var other = kit.App.Db();
        await using var transaction = await other.Database.BeginTransactionAsync(Ct);
        await other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.households WHERE owner_user_id = {ana.UserId} FOR UPDATE", Ct);

        var inviting = kit.StatusAsync("POST", "/invites", ana, new { kind = HouseholdKinds.Family, length = $"date:{today:yyyy-MM-dd}" });
        await kit.WaitForTheLockAsync(inviting);
        kit.App.Time.Jump(TimeSpan.FromDays(2));
        await transaction.CommitAsync(Ct);

        (await inviting.WaitAsync(TimeSpan.FromSeconds(20), Ct)).Should().Be(400);
        await using var db = kit.App.Db();
        (await db.HouseholdInvites.AnyAsync(Ct)).Should().BeFalse();
    }
}
