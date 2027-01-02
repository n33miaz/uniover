using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Audit;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.SharedKernel.Audit;
using static UniOver.IntegrationTests.Identity.People.PeopleKit;

namespace UniOver.IntegrationTests.Identity.People;

/// <summary>What an administrator of people does with the accounts of others, and what stays with the owner.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PeopleManagerTests(PostgresFixture postgres)
{
    private static string[] Strings(JsonElement array) => [.. array.EnumerateArray().Select(e => e.GetString()!)];

    [Fact]
    public async Task OnlyTheOwner_WithTheConfirmation_MakesAnAdministrator_AndTakesItBack()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var target = await GuestAsync(app, "Alice");
        var other = await GuestAsync(app, "Bia");
        var route = $"{GuestsRoute}/{target.UserId}/people-manager";

        using (var plain = await app.SendAsync(HttpMethod.Post, route, bearer: owner.AccessToken))
        {
            await ProblemAsync(plain, HttpStatusCode.Forbidden, StepUp.RequiredProblemType);
        }

        await ConfirmAsync(app, other.Login, ManagerAction);
        using (var guest = await app.SendAsync(HttpMethod.Post, route, bearer: other.Login.AccessToken))
        {
            guest.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        Strings((await JsonAsync(app, "/api/v1/identity/me", owner)).GetProperty("manages")).Should().Equal("people", "people-managers", "system");
        Strings((await JsonAsync(app, "/api/v1/identity/me", target.Login)).GetProperty("manages")).Should().BeEmpty();

        await ConfirmAsync(app, owner, ManagerAction);
        using (var granted = await app.SendAsync(HttpMethod.Post, route, bearer: owner.AccessToken))
        {
            granted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var me = await JsonAsync(app, "/api/v1/identity/me", target.Login);
        Strings(me.GetProperty("manages")).Should().Equal("people");
        Strings(me.GetProperty("permissions")).Should().Equal(AccessPermissions.All, "the catalog of permissions does not change");
        me.GetProperty("role").GetString().Should().Be("guest");
        (await JsonAsync(app, GuestsRoute, target.Login)).GetArrayLength().Should().Be(1);

        using (var removed = await app.SendAsync(HttpMethod.Delete, route, bearer: owner.AccessToken))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var after = await app.GetAsync(GuestsRoute, target.Login.AccessToken);
        after.StatusCode.Should().Be(HttpStatusCode.Forbidden, "taking it back holds at once, with the token still valid");
        (await AuditAsync(app, "people_manager_granted")).Should().ContainSingle().Which.Detail.Should().Be(target.UserId.ToString("N"));
        (await AuditAsync(app, "people_manager_removed")).Should().ContainSingle().Which.Detail.Should().Be(target.UserId.ToString("N"));
    }

    [Fact]
    public async Task TheAdministrator_ManagesAPerson_AndTheOwnerSeesItInTheTrail()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice");
        var person = await GuestAsync(app, "Bia", AccessPermissions.TvModule);

        await ConfirmAsync(app, manager.Login, "identity.permissions-change");
        using (var permissions = await app.SendAsync(
            HttpMethod.Put, $"{GuestsRoute}/{person.UserId}/permissions",
            new { permissions = new[] { AccessPermissions.TvModule, AccessPermissions.TvControl } }, manager.Login.AccessToken))
        {
            permissions.StatusCode.Should().Be(HttpStatusCode.OK, await permissions.Content.ReadAsStringAsync(Ct));
        }

        await ConfirmAsync(app, manager.Login, "identity.guest-invite");
        using (var invite = await app.SendAsync(
            HttpMethod.Post, Invites, new { displayName = "Caio", permissions = new[] { AccessPermissions.TvModule } }, manager.Login.AccessToken))
        {
            invite.StatusCode.Should().Be(HttpStatusCode.OK, await invite.Content.ReadAsStringAsync(Ct));
            using var accepted = await GuestSeed.AcceptAsync(
                app.Client, (await IdentityApp.JsonAsync(invite)).GetProperty("token").GetString(), GuestSeed.NewEmail(), GuestSeed.NewPassword());
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        foreach (var step in new[] { "pause", "resume", "revoke" })
        {
            using var response = await app.SendAsync(HttpMethod.Post, $"{GuestsRoute}/{person.UserId}/{step}", bearer: manager.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.NoContent, step);
        }

        var trail = await JsonAsync(app, $"{AuditKit.Route}?person={person.UserId}&module=identity", owner);
        var byManager = trail.GetProperty("items").EnumerateArray()
            .Where(i => i.GetProperty("actor").ValueKind == JsonValueKind.Object && i.GetProperty("actor").GetProperty("id").GetGuid() == manager.UserId)
            .Select(i => i.GetProperty("action").GetString());
        byManager.Should().BeEquivalentTo("permissions_changed", "guest_paused", "guest_resumed", "guest_revoked");
    }

    [Fact]
    public async Task TheAdministrator_NeverTouchesTheOwner_AnotherAdministrator_OrThemselves()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var ownerId = await AuditKit.OwnerIdAsync(app);
        var manager = await ManagerAsync(app, owner, "Alice");
        var peer = await ManagerAsync(app, owner, "Bia");
        await ConfirmAsync(app, manager.Login, "identity.permissions-change");

        foreach (var (id, status) in new[]
            { (ownerId, HttpStatusCode.NotFound), (peer.UserId, HttpStatusCode.Forbidden), (manager.UserId, HttpStatusCode.Forbidden) })
        {
            var calls = new (HttpMethod Method, string Route, object? Body)[]
            {
                (HttpMethod.Post, "pause", null),
                (HttpMethod.Post, "resume", null),
                (HttpMethod.Post, "revoke", null),
                (HttpMethod.Put, "permissions", new { permissions = new[] { AccessPermissions.TvModule } }),
                (HttpMethod.Put, "limits", new { modules = Array.Empty<object>() }),
                (HttpMethod.Post, "extra-minutes", new { module = AccessPermissions.TvModule, minutes = 10 }),
                (HttpMethod.Get, "usage", null),
            };
            foreach (var (method, route, body) in calls)
            {
                using var response = await app.SendAsync(method, $"{GuestsRoute}/{id}/{route}", body, manager.Login.AccessToken);
                response.StatusCode.Should().Be(status, $"{method} {route}: {await response.Content.ReadAsStringAsync(Ct)}");
                if (status == HttpStatusCode.Forbidden)
                {
                    await ProblemAsync(response, status, "person-protected");
                }
            }
        }

        // The lists show only who can be managed, and the trail is always about one of them.
        (await JsonAsync(app, GuestsRoute, manager.Login)).GetArrayLength().Should().Be(0);
        (await JsonAsync(app, "/api/v1/identity/people-usage", manager.Login)).GetArrayLength().Should().Be(0);
        using var trail = await app.GetAsync($"{AuditKit.Route}?person={ownerId}", manager.Login.AccessToken);
        trail.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await using var db = app.Db();
        (await db.Users.CountAsync(u => u.PausedAt != null || u.DisabledAt != null, Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData("revoke")]
    [InlineData("pause")]
    [InlineData("resume")]
    public async Task AnAdministratorActingOnAnother_IsRefused_WithoutWaitingForTheirOwnAccount(string action)
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice");
        var peer = await ManagerAsync(app, owner, "Bia");

        // What the other one does at the same time: their request has already locked this account, as its target.
        await using var other = app.Db();
        await using var transaction = await other.Database.BeginTransactionAsync(Ct);
        await other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.users WHERE id = {manager.UserId} FOR NO KEY UPDATE", Ct);

        using var response = await app.SendAsync(HttpMethod.Post, $"{GuestsRoute}/{peer.UserId}/{action}", bearer: manager.Login.AccessToken)
            .WaitAsync(TimeSpan.FromSeconds(10), Ct);
        await ProblemAsync(response, HttpStatusCode.Forbidden, "person-protected");
    }

    [Fact]
    public async Task TheAdministrator_NeverReachesWhatBelongsToTheOwner()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice");
        var person = await GuestAsync(app, "Bia");
        await ConfirmAsync(app, manager.Login, ManagerAction);
        await ConfirmAsync(app, manager.Login, "identity.system-settings-change");

        foreach (var (method, route) in new[]
        {
            (HttpMethod.Post, $"{GuestsRoute}/{person.UserId}/people-manager"),
            (HttpMethod.Delete, $"{GuestsRoute}/{person.UserId}/people-manager"),
            (HttpMethod.Get, $"{GuestsRoute}/{person.UserId}/sessions"),
            (HttpMethod.Get, "/api/v1/identity/system-settings"),
            (HttpMethod.Get, "/api/v1/identity/capacity"),
        })
        {
            using var response = await app.SendAsync(method, route, bearer: manager.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {route}");
        }
    }

    [Fact]
    public async Task TheAdministrator_NeverGivesAPermissionTheyDoNotHave_InAnEditOrInAnInvite()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule, AccessPermissions.TvControl);
        var person = await GuestAsync(app, "Bia", AccessPermissions.TvModule, AccessPermissions.TrainingModule);
        await ConfirmAsync(app, manager.Login, "identity.permissions-change");
        await ConfirmAsync(app, manager.Login, "identity.guest-invite");
        var route = $"{GuestsRoute}/{person.UserId}/permissions";

        using (var more = await app.SendAsync(
            HttpMethod.Put, route, new { permissions = new[] { AccessPermissions.TvModule, AccessPermissions.TvPower } }, manager.Login.AccessToken))
        {
            await ProblemAsync(more, HttpStatusCode.Forbidden, "permission-not-held");
        }

        // What the person already had, given by someone else, may stay.
        using (var kept = await app.SendAsync(
            HttpMethod.Put, route,
            new { permissions = new[] { AccessPermissions.TvModule, AccessPermissions.TvControl, AccessPermissions.TrainingModule } },
            manager.Login.AccessToken))
        {
            kept.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var invite = await app.SendAsync(
            HttpMethod.Post, Invites, new { displayName = "Caio", permissions = new[] { AccessPermissions.PcModule } }, manager.Login.AccessToken);
        await ProblemAsync(invite, HttpStatusCode.Forbidden, "permission-not-held");
    }

    [Theory]
    [InlineData("removed")]
    [InlineData("paused")]
    [InlineData("reduced")]
    public async Task APendingInviteOfAnAdministrator_StopsWorking_WhenTheyCanNoLongerGiveIt(string change)
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule, AccessPermissions.TrainingModule);
        await ConfirmAsync(app, manager.Login, "identity.guest-invite");
        using var invite = await app.SendAsync(
            HttpMethod.Post, Invites, new { displayName = "Caio", permissions = new[] { AccessPermissions.TvModule } }, manager.Login.AccessToken);
        var token = (await IdentityApp.JsonAsync(invite)).GetProperty("token").GetString();

        await ConfirmAsync(app, owner, "identity.permissions-change");
        using var changed = change switch
        {
            "removed" => await app.SendAsync(HttpMethod.Delete, $"{GuestsRoute}/{manager.UserId}/people-manager", bearer: owner.AccessToken),
            "paused" => await app.SendAsync(HttpMethod.Post, $"{GuestsRoute}/{manager.UserId}/pause", bearer: owner.AccessToken),
            _ => await app.SendAsync(
                HttpMethod.Put, $"{GuestsRoute}/{manager.UserId}/permissions",
                new { permissions = new[] { AccessPermissions.TrainingModule } }, owner.AccessToken),
        };
        changed.IsSuccessStatusCode.Should().BeTrue();

        using var accepted = await GuestSeed.AcceptAsync(app.Client, token, GuestSeed.NewEmail(), GuestSeed.NewPassword());
        accepted.IsSuccessStatusCode.Should().BeFalse();
        await using var db = app.Db();
        (await db.Users.CountAsync(Ct)).Should().Be(2);
    }

    [Fact]
    public async Task AnInviteAcceptedWhileItsCreatorLosesThePower_WaitsForTheChange_AndIsRefused()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule);
        var token = await InviteAsync(app, manager);

        // The change, mid-flight: the account is locked and the invites are not withdrawn yet (the order of PeopleManagerChangeHandler).
        await using var change = app.Db();
        await using var transaction = await change.Database.BeginTransactionAsync(Ct);
        await change.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.users WHERE id = {manager.UserId} FOR NO KEY UPDATE", Ct);

        var accept = GuestSeed.AcceptAsync(app.Client, token, GuestSeed.NewEmail(), GuestSeed.NewPassword());
        await WaitForALockAsync(app, accept);

        var now = app.Time.GetUtcNow();
        await change.GuestInvites.Where(i => i.CreatedBy == manager.UserId).ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, now), Ct);
        await change.Users.Where(u => u.Id == manager.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.PeopleManagerSince, (DateTimeOffset?)null), Ct);
        await transaction.CommitAsync(Ct);

        using var accepted = await accept.WaitAsync(TimeSpan.FromSeconds(30), Ct);
        ((int)accepted.StatusCode).Should().BeInRange(400, 499);
        await using var db = app.Db();
        (await db.Users.CountAsync(Ct)).Should().Be(2);
    }

    [Theory]
    [InlineData("people-manager")]
    [InlineData("revoke")]
    public async Task AnInviteStillBeingIssued_WhenItsCreatorLosesThePower_IsWithdrawnToo(string change)
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule);
        await ConfirmAsync(app, manager.Login, "identity.guest-invite");
        var tv = ConfiguredTv.CreateWithoutPc("Sala", "webos", "hash", manager.UserId, app.Time.GetUtcNow());
        await using var televisions = UniOver.IntegrationTests.Tv.TvApp.CreateContext(app.Database.OwnerConnection);
        televisions.Tvs.Add(tv);
        await televisions.SaveChangesAsync(Ct);

        // The issue stops after its authority was checked and before the invite is saved, where it asks whose the televisions are.
        await using var transaction = await televisions.Database.BeginTransactionAsync(Ct);
        await televisions.Database.ExecuteSqlRawAsync("LOCK TABLE tv.tvs IN ACCESS EXCLUSIVE MODE", Ct);
        var issue = app.SendAsync(
            HttpMethod.Post, Invites, new { displayName = "Caio", permissions = new[] { AccessPermissions.TvModule }, tvIds = new[] { tv.Id } },
            manager.Login.AccessToken);
        await WaitForALockAsync(app, issue);

        var removal = app.SendAsync(
            change == "revoke" ? HttpMethod.Post : HttpMethod.Delete, $"{GuestsRoute}/{manager.UserId}/{change}", bearer: owner.AccessToken);
        await WaitForALockAsync(app, removal, waiting: 2, orTheEnd: true);
        await transaction.CommitAsync(Ct);

        using var issued = await issue.WaitAsync(TimeSpan.FromSeconds(30), Ct);
        using var removed = await removal.WaitAsync(TimeSpan.FromSeconds(30), Ct);
        issued.StatusCode.Should().Be(HttpStatusCode.OK, await issued.Content.ReadAsStringAsync(Ct));
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var db = app.Db();
        (await db.GuestInvites.CountAsync(i => i.UsedAt == null && i.RevokedAt == null, Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData("revoke", "revoked", 0)]
    [InlineData("pause", "pending", 1)]
    public async Task ThePendingInvitesOfAnAdministrator_EndWithTheAccount_ButNotWithAPause(string change, string status, int pending)
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule);
        await InviteAsync(app, manager);

        using (var changed = await app.SendAsync(HttpMethod.Post, $"{GuestsRoute}/{manager.UserId}/{change}", bearer: owner.AccessToken))
        {
            changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await JsonAsync(app, Invites, owner)).EnumerateArray().Single(i => i.GetProperty("displayName").GetString() == "Caio")
            .GetProperty("status").GetString().Should().Be(status);
        await using var db = app.Db();
        (await db.GuestInvites.CountAsync(i => i.UsedAt == null && i.RevokedAt == null, Ct)).Should().Be(pending);
    }

    private static async Task<string?> InviteAsync(IdentityApp app, GuestSession manager)
    {
        await ConfirmAsync(app, manager.Login, "identity.guest-invite");
        using var invite = await app.SendAsync(
            HttpMethod.Post, Invites, new { displayName = "Caio", permissions = new[] { AccessPermissions.TvModule } }, manager.Login.AccessToken);
        return (await IdentityApp.JsonAsync(invite)).GetProperty("token").GetString();
    }

    /// <summary>Until <paramref name="request"/> waits for a lock of another transaction (or ends, which the caller then sees).</summary>
    private static async Task WaitForALockAsync(IdentityApp app, Task request, int waiting = 1, bool orTheEnd = false)
    {
        await using var db = app.Db();
        var deadline = DateTime.UtcNow.AddSeconds(20);
        while (!request.IsCompleted && DateTime.UtcNow < deadline)
        {
            var blocked = await db.Database.SqlQuery<int>(
                $"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                """).SingleAsync(Ct);
            if (blocked >= waiting)
            {
                return;
            }

            await Task.Delay(20, Ct);
        }

        if (orTheEnd && request.IsCompleted)
        {
            return;
        }

        request.IsCompleted.Should().BeFalse("the request has to wait for the change that is already running");
        throw new TimeoutException("The request never waited for the lock.");
    }

    [Fact]
    public async Task TheTrailOfTheAdministrator_IsAboutOnePerson_WithoutTheNetworkAddress()
    {
        await using var app = await StartAsync(postgres);
        var owner = await app.LoginAsync();
        var manager = await ManagerAsync(app, owner, "Alice");
        var person = await GuestAsync(app, "Bia");
        await AuditKit.AddAsync(app.Database, AuditKit.Command(person.UserId, "tv.wake", null, true, app.Time.GetUtcNow()));

        using (var open = await app.GetAsync(AuditKit.Route, manager.Login.AccessToken))
        {
            open.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        var trail = await JsonAsync(app, $"{AuditKit.Route}?person={person.UserId}", manager.Login);
        trail.GetProperty("items").GetArrayLength().Should().BeGreaterThan(1);
        trail.GetRawText().Should().NotContain("203.0.113.5").And.NotContain("UA-tv");

        using var export = await app.GetAsync($"{AuditKit.Route}/export?person={person.UserId}", manager.Login.AccessToken);
        export.StatusCode.Should().Be(HttpStatusCode.OK);
        (await export.Content.ReadAsStringAsync(Ct)).Should().Contain("tv.wake").And.NotContain("203.0.113.5");
        (await JsonAsync(app, $"{AuditKit.Route}?person={person.UserId}", owner)).GetRawText().Should().Contain("203.0.113.5");
    }

    [Fact]
    public async Task EveryTrailSource_OfThisApp_HasItsTables()
    {
        await using var app = await StartAsync(postgres);
        await using var scope = app.Services.CreateAsyncScope();

        foreach (var source in scope.ServiceProvider.GetServices<IAuditSource>())
        {
            await source.Awaiting(s => s.ReadAsync(new AuditQuery(1, null, null, null, [], null, null), Ct))
                .Should().NotThrowAsync("the database of these tests needs the tables of the module {0}", source.Info.Module);
        }
    }
}
