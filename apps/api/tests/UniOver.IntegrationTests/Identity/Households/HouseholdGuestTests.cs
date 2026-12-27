using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>Guest accounts in a household, what an invite shows before it is accepted, and what other modules can ask.</summary>
[Collection(PostgresGroup.Name)]
public sealed class HouseholdGuestTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Guest_ByDefault_CreatesJoinsAndLeaves_WithoutGainingAnyRight()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (creator, guest) = (await kit.GuestAsync(), await kit.GuestAsync());
        var before = await RightsAsync(kit, guest);

        (await kit.CreateAsync(creator)).GetProperty("role").GetString().Should().Be("owner");
        await kit.JoinAsync(ana, guest);

        (await kit.MembersAsync(guest)).Should().Equal(ana.UserId, guest.UserId);
        (await RightsAsync(kit, guest)).Should().Be(before, "a household only says who may share with whom");
        using (var admin = await kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/guests", null, guest.Token))
        {
            ((int)admin.StatusCode).Should().Be(403);
        }

        (await kit.LeaveAsync(guest)).Should().Be(204);
        (await kit.HouseholdAsync(guest)).Should().BeNull();
    }

    [Fact]
    public async Task Guest_Revoked_LeavesTheMemberList_AndIsRefused()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var guest = await kit.GuestAsync();
        await kit.JoinAsync(ana, guest);
        var (_, token) = await kit.InviteAsync(ana);

        await RevokeAsync(kit, ana, guest);

        (await kit.MembersAsync(ana)).Should().Equal(ana.UserId);
        (await kit.AcceptAsync(guest, token)).Should().BeOneOf(401, 403);
        (await kit.StatusAsync("POST", "/invites/preview", guest, new { token })).Should().BeOneOf(401, 403);
        await using var db = kit.App.Db();
        (await db.Set<UniOver.BuildingBlocks.Messaging.OutboxMessage>().Where(m => m.Type == HouseholdMemberRemoved.EventType).ToListAsync(Ct))
            .Select(m => JsonDocument.Parse(m.Payload).RootElement.GetProperty("userId").GetGuid())
            .Should().Equal(guest.UserId);
    }

    [Fact]
    public async Task Guest_RevokedWhileOwner_EndsTheHousehold()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var guest = await kit.GuestAsync();
        await kit.CreateAsync(guest);
        await kit.ConfirmAsync(guest);
        await kit.JoinAsync(guest, bia);
        await kit.JoinAsync(ana, guest);

        await RevokeAsync(kit, ana, guest);

        (await kit.HouseholdAsync(bia)).Should().BeNull();
        (await kit.MembersAsync(ana)).Should().Equal([ana.UserId], "it leaves the ones of other people too");
    }

    [Fact]
    public async Task Preview_ShowsWhatTheInviteSays_AndChangesNothing()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana);

        var shown = await kit.OkAsync("POST", "/invites/preview", bia, new { token });

        shown.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("name", "expiresAt", "kind", "until", "modules");
        shown.GetProperty("name").GetString().Should().Be("Casa");
        shown.GetProperty("expiresAt").GetDateTimeOffset().Should().Be(kit.App.Time.GetUtcNow().AddHours(48));
        (await kit.HouseholdAsync(bia)).Should().BeNull();
        (await kit.StatusAsync("POST", "/invites/preview", null, new { token })).Should().Be(401);
        (await kit.AcceptAsync(bia, token)).Should().Be(200, "looking does not spend the invite");
    }

    [Fact]
    public async Task Preview_OfAnInvalidToken_AnswersAsTheAcceptance()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        await kit.CreateAsync(ana);
        var used = await kit.InviteAsync(ana);
        (await kit.AcceptAsync(bia, used.Token)).Should().Be(200);
        var expired = await kit.InviteAsync(ana);
        await using (var db = kit.App.Db())
        {
            await db.Database.ExecuteSqlAsync(
                $"UPDATE identity.household_invites SET expires_at = {kit.App.Time.GetUtcNow()} WHERE id = {expired.Id}", Ct);
        }

        var answers = new List<string>();
        foreach (var (path, token) in new[]
        {
            ("/invites/accept", used.Token), ("/invites/preview", used.Token),
            ("/invites/preview", expired.Token), ("/invites/preview", new string('A', 43)), ("/invites/preview", "short"),
        })
        {
            using var response = await kit.SendAsync("POST", path, caio, new { token });
            var body = await PasskeyApp.JsonAsync(response);
            answers.Add($"{(int)response.StatusCode} {body.GetProperty("type")} {body.GetProperty("title")}");
        }

        answers.Distinct().Should().ContainSingle().Which.Should().StartWith("410 ");
    }

    [Fact]
    public async Task Directory_AnswersOnlyForWhoIsInTheSameHouseholdNow()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia, caio) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"), await kit.PersonAsync("Caio"));
        var household = (await kit.CreateAsync(ana)).GetProperty("id").GetGuid();
        await kit.CreateAsync(caio);
        await kit.JoinAsync(ana, bia);
        await using var scope = kit.App.Services.CreateAsyncScope();
        var directory = scope.ServiceProvider.GetRequiredService<IHouseholdDirectory>();

        (await directory.SharesHouseholdAsync(ana.UserId, bia.UserId, Ct)).Should().BeTrue();
        (await directory.SharesHouseholdAsync(ana.UserId, caio.UserId, Ct)).Should().BeFalse();
        (await directory.SharesHouseholdAsync(ana.UserId, ana.UserId, Ct)).Should().BeFalse();
        var circle = (await directory.MembersOfAsync(bia.UserId, Ct)).Should().ContainSingle().Subject;
        circle.HouseholdId.Should().Be(household);
        circle.UserIds.Should().BeEquivalentTo([ana.UserId, bia.UserId]);

        (await kit.StatusAsync("POST", $"/members/{bia.UserId}/pause", ana)).Should().Be(204);
        (await directory.SharesHouseholdAsync(ana.UserId, bia.UserId, Ct)).Should().BeFalse("a paused person takes no part");
        (await kit.LeaveAsync(bia)).Should().Be(204);
        (await directory.SharesHouseholdAsync(ana.UserId, bia.UserId, Ct)).Should().BeFalse();
        (await directory.MembersOfAsync(bia.UserId, Ct)).Should().BeEmpty();
    }

    private static async Task RevokeAsync(HouseholdKit kit, Person admin, Person guest)
    {
        using var response = await kit.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/revoke", null, admin.Token);
        ((int)response.StatusCode).Should().Be(204);
    }

    private static async Task<string> RightsAsync(HouseholdKit kit, Person who)
    {
        using var response = await kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/me", null, who.Token);
        response.EnsureSuccessStatusCode();
        return (await PasskeyApp.JsonAsync(response)).GetRawText();
    }
}
