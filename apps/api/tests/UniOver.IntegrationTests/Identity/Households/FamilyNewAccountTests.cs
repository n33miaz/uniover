using System.Net.Http.Json;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity;
using UniOver.Modules.Identity.Domain;
using UniOver.Tests.Support;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>A link of a family accepted by who has no account yet.</summary>
[Collection(PostgresGroup.Name)]
public sealed class FamilyNewAccountTests(PostgresFixture postgres)
{
    private static readonly string[] OwnDevices = ["module:tv", "tv:control", "tv:power", "tv:launch", "module:pc", "pc:screen"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<(int Status, JsonElement Body)> NewAsync(
        HouseholdKit kit, string token, string? email = null, string name = "Visita", bool client = true)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, HouseholdKit.Route + "/invites/accept-new")
        {
            Content = JsonContent.Create(new { token, name, email = email ?? $"{Guid.NewGuid():N}@uniover.test", password = IdentityApp.NewPassword() }),
        };
        if (client)
        {
            request.Headers.Add(IdentityApp.ClientHeader, "web");
        }

        using var response = await kit.App.Client.SendAsync(request, Ct);
        return ((int)response.StatusCode, await PasskeyApp.JsonAsync(response));
    }

    [Fact]
    public async Task TheLink_CreatesASignedInAccount_WithThePermissionsOfItsOwnDevices_Once()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (_, token) = await kit.InviteAsync(ana, new { kind = "guest", length = "day" });

        (await NewAsync(kit, token, client: false)).Status.Should().Be(400);
        (await NewAsync(kit, token, email: "nope")).Status.Should().Be(400);
        (await NewAsync(kit, token, name: " ")).Status.Should().Be(400);
        (await NewAsync(kit, token, email: ana.Email)).Status.Should().Be(409, "the link stays valid");
        var (status, body) = await NewAsync(kit, token);
        status.Should().Be(200);
        (await NewAsync(kit, token)).Status.Should().Be(410);

        using var me = await kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/me", null, body.GetProperty("accessToken").GetString());
        var account = await PasskeyApp.JsonAsync(me);
        account.GetProperty("role").GetString().Should().Be("guest");
        account.GetProperty("permissions").EnumerateArray().Select(p => p.GetString()).Should().BeEquivalentTo(OwnDevices);
        var id = account.GetProperty("id").GetGuid();
        (await kit.MembersAsync(ana)).Should().BeEquivalentTo([ana.UserId, id]);
        using var people = await kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/guests", null, ana.Token);
        (await PasskeyApp.JsonAsync(people)).EnumerateArray().Select(p => p.GetProperty("id").GetGuid()).Should().Contain(id);
        await using var db = kit.App.Db();
        var grants = await db.UserGrants.Where(g => g.UserId == id).ToListAsync(Ct);
        grants.Select(g => g.Permission).Should().BeEquivalentTo(OwnDevices);
        grants.Should().OnlyContain(g => g.GrantedBy == ana.UserId);
        (await db.HouseholdMembers.SingleAsync(m => m.UserId == id, Ct)).Until.Should().Be(kit.App.Time.GetUtcNow().AddDays(1));
        (await db.LoginAudit.Where(a => a.UserId == id).Select(a => a.Event).ToListAsync(Ct))
            .Should().BeEquivalentTo(AuditEvents.HouseholdInviteAccepted, AuditEvents.LoginSucceeded);
    }

    /// <summary>The list replaces the default one. An empty value is how the environment says none.</summary>
    [Theory]
    [InlineData("", "")]
    [InlineData(":0", "module:shopping")]
    public async Task TheOption_SaysWhatTheAccountIsBornWith(string key, string value)
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:NewAccountPermissions" + key, value));
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);

        (await NewAsync(kit, (await kit.InviteAsync(ana)).Token)).Status.Should().Be(200);

        await using var db = kit.App.Db();
        (await db.UserGrants.Select(g => g.Permission).ToListAsync(Ct)).Should().Equal(value.Length == 0 ? [] : [value]);
    }

    [Theory]
    [InlineData("module:unknown")]
    [InlineData("tv:control")]
    public void AListThatIsNotValid_IsRefusedAtTheStart(string permission) =>
        IdentityModuleOptions.IsValid(new() { Households = { NewAccountPermissions = [permission] } }).Should().BeFalse();

    [Fact]
    public async Task AHolderWhoDoesNotManagePeople_CreatesUpToTheLimit_AlsoTwoAtTheSameTime()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:MaxNewAccounts", "2"));
        var bia = await kit.GuestAsync();
        await kit.ConfirmAsync(bia);
        await kit.CreateAsync(bia);
        var older = await kit.GuestAsync();
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        await kit.JoinAsync(bia, older);
        (await NewAsync(kit, (await kit.InviteAsync(bia)).Token)).Status.Should().Be(200);
        string[] tokens = [(await kit.InviteAsync(bia)).Token, (await kit.InviteAsync(bia)).Token];

        var answers = await Race.RunTogetherAsync(2, i => NewAsync(kit, tokens[i]), Ct);

        answers.Select(a => a.Status).Should().BeEquivalentTo([200, 409]);
        answers.Single(a => a.Status == 409).Body.GetProperty("type").GetString().Should().EndWith("household-new-accounts-limit");
        await using var db = kit.App.Db();
        await db.Users.Where(u => u.Id == bia.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.PeopleManagerSince, kit.App.Time.GetUtcNow()), Ct);
        (await NewAsync(kit, (await kit.InviteAsync(bia)).Token)).Status.Should().Be(200, "who manages people has no such limit");
    }

    [Fact]
    public async Task TheLimitOfNewAccounts_HoldsWithAClockThatMovesAtEachReading()
    {
        await using var kit = await HouseholdKit.StartAsync(
            postgres,
            services =>
            {
                var time = (FakeTimeProvider)services.Last(s => s.ServiceType == typeof(TimeProvider)).ImplementationInstance!;
                services.Replace(ServiceDescriptor.Singleton<TimeProvider>(new MovingClock(time)));
            },
            database: null,
            ("Modules:Identity:Households:MaxNewAccounts", "2"));
        var bia = await kit.GuestAsync();
        await kit.ConfirmAsync(bia);
        await kit.CreateAsync(bia);

        // An account that was created by other means while the link waited is not one of the link.
        var (_, waiting) = await kit.InviteAsync(bia);
        (await kit.AcceptAsync(await kit.GuestAsync(), waiting)).Should().Be(200);

        List<int> answers = [];
        for (var i = 0; i < 3; i++)
        {
            answers.Add((await NewAsync(kit, (await kit.InviteAsync(bia)).Token)).Status);
        }

        answers.Should().Equal(200, 200, 409);
    }

    [Fact]
    public async Task WithTheOptionAtZero_OnlyTheOwnerAndWhoManagesPeopleCreateAccounts()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres, ("Modules:Identity:Households:MaxNewAccounts", "0"));
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.GuestAsync());
        await kit.ConfirmAsync(bia);
        await kit.CreateAsync(ana);
        await kit.CreateAsync(bia);
        var (_, token) = await kit.InviteAsync(bia);

        (await NewAsync(kit, token)).Status.Should().Be(409);
        (await NewAsync(kit, (await kit.InviteAsync(ana)).Token)).Status.Should().Be(200);
        (await kit.AcceptAsync(await kit.GuestAsync(), token)).Should().Be(200, "it still serves who has an account");
    }

    [Fact]
    public async Task ALinkOfAPausedHolder_CreatesNoAccount()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var bia = await kit.GuestAsync();
        await kit.ConfirmAsync(bia);
        await kit.CreateAsync(bia);
        var (_, token) = await kit.InviteAsync(bia);
        await using var db = kit.App.Db();
        await db.Users.Where(u => u.Id == bia.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, kit.App.Time.GetUtcNow()), Ct);

        (await NewAsync(kit, token)).Status.Should().Be(410);
    }

    [Fact]
    public async Task AnInviteWhoseAccessHasEnded_IsInvalid_AlsoWhileItsLinkHasNotExpired()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var (ana, bia) = (await kit.PersonAsync("Ana"), await kit.PersonAsync("Bia"));
        await kit.CreateAsync(ana);
        var (id, token) = await kit.InviteAsync(ana);
        await using var db = kit.App.Db();
        await db.Database.ExecuteSqlAsync(
            $"UPDATE identity.household_invites SET until = {kit.App.Time.GetUtcNow()} WHERE id = {id}", Ct);
        var email = $"{Guid.NewGuid():N}@uniover.test";

        (await kit.StatusAsync("POST", "/invites/preview", bia, new { token })).Should().Be(410);
        (await kit.AcceptAsync(bia, token)).Should().Be(410);
        (await NewAsync(kit, token, email)).Status.Should().Be(410);

        (await db.Users.AnyAsync(u => u.Email == email, Ct)).Should().BeFalse();
        (await db.HouseholdInvites.Where(i => i.Id == id).Select(i => i.UsedAt).SingleAsync(Ct)).Should().BeNull();
        (await db.HouseholdMembers.AnyAsync(m => m.UserId != ana.UserId, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task ALinkThatExpiresWhileTheHouseholdIsLocked_CreatesNoAccount()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (id, token) = await kit.InviteAsync(ana);
        await using var db = kit.App.Db();
        var expiresAt = await db.HouseholdInvites.Where(i => i.Id == id).Select(i => i.ExpiresAt).SingleAsync(Ct);
        var email = $"{Guid.NewGuid():N}@uniover.test";

        var (status, _) = await NewWhileLockedAsync(kit, ana, token, email, expiresAt - kit.App.Time.GetUtcNow());

        status.Should().Be(410);
        (await db.Users.AnyAsync(u => u.Email == email, Ct)).Should().BeFalse();
        (await db.HouseholdInvites.Where(i => i.Id == id).Select(i => i.UsedAt).SingleAsync(Ct)).Should().BeNull();
        (await db.HouseholdMembers.AnyAsync(m => m.UserId != ana.UserId, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task AnAccountThatWaitedForTheHousehold_IsBornWhenTheLinkIsUsed()
    {
        await using var kit = await HouseholdKit.StartAsync(postgres);
        var ana = await kit.PersonAsync("Ana");
        await kit.CreateAsync(ana);
        var (id, token) = await kit.InviteAsync(ana);
        var email = $"{Guid.NewGuid():N}@uniover.test";

        (await NewWhileLockedAsync(kit, ana, token, email, TimeSpan.FromMinutes(1))).Status.Should().Be(200);

        await using var db = kit.App.Db();
        var invite = await db.HouseholdInvites.SingleAsync(i => i.Id == id, Ct);
        var account = await db.Users.SingleAsync(u => u.Email == email, Ct);
        invite.UsedAt.Should().Be(kit.App.Time.GetUtcNow(), "the clock is read after the wait");
        invite.UsedBy.Should().Be(account.Id);
        account.CreatedAt.Should().Be(invite.UsedAt!.Value, "the limit of new accounts counts on it");
    }

    /// <summary>Accepts the link while another transaction holds the household for <paramref name="held"/>.</summary>
    private static async Task<(int Status, JsonElement Body)> NewWhileLockedAsync(
        HouseholdKit kit, Person owner, string token, string email, TimeSpan held)
    {
        await using var other = kit.App.Db();
        await using var transaction = await other.Database.BeginTransactionAsync(Ct);
        await other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.households WHERE owner_user_id = {owner.UserId} FOR UPDATE", Ct);
        var accepting = NewAsync(kit, token, email);
        await kit.WaitForTheLockAsync(accepting);
        kit.App.Time.Jump(held);
        await transaction.CommitAsync(Ct);
        return await accepting.WaitAsync(TimeSpan.FromSeconds(20), Ct);
    }

    /// <summary>The clock of the test, a millisecond later at each reading, as no two readings of a real one are the same.</summary>
    private sealed class MovingClock(FakeTimeProvider time) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow()
        {
            time.Jump(TimeSpan.FromMilliseconds(1));
            return time.GetUtcNow();
        }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period) =>
            time.CreateTimer(callback, state, dueTime, period);
    }
}
