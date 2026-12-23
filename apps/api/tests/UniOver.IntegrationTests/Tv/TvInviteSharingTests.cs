using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Tv;

/// <summary>An invite that says which TVs are shared, and the memberships its acceptance creates (ADR 0043, step c).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvInviteSharingTests(PostgresFixture postgres)
{
    private const string InvitesRoute = "/api/v1/identity/guest-invites";

    private static readonly string[] TvOnly = ["module:tv", "tv:control"];

    private static readonly string[] TrainingOnly = ["module:training"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<(TvApp App, VirtualAuthenticator Passkey, Guid Administrator)> StartAsync(PostgresFixture postgres)
    {
        var app = await TvApp.StartAsync(postgres);
        var passkey = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(passkey);
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        return (app, passkey, await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct));
    }

    /// <summary>A TV that is not the default one, on a PC of <paramref name="ownerId"/>, without any member.</summary>
    private static async Task<Guid> AddTvAsync(TvApp app, Guid ownerId, string pcName)
    {
        var pc = await app.PairAsync(pcName);
        await using var db = app.Db();
        var tv = ConfiguredTv.Create(null, pc.Slug, false, ownerId, app.Time.GetUtcNow());
        db.Tvs.Add(tv);
        await db.SaveChangesAsync(Ct);
        await GiveAsync(app, tv.Id, ownerId);
        return tv.Id;
    }

    private static async Task GiveAsync(TvApp app, Guid tvId, Guid ownerId)
    {
        await using var db = app.Db();
        var slug = await db.Tvs.Where(t => t.Id == tvId).Select(t => t.AgentSlug).SingleAsync(Ct);
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await devices.Agents.Where(a => a.Slug == slug).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, ownerId), Ct);
    }

    private static async Task<HttpResponseMessage> InviteAsync(TvApp app, VirtualAuthenticator passkey, object body)
    {
        await app.ConfirmOwnerActionAsync(passkey, "identity.guest-invite");
        return await app.SendAsync(HttpMethod.Post, InvitesRoute, body);
    }

    private static async Task<(Guid Id, string Token)> InvitedAsync(TvApp app, VirtualAuthenticator passkey, params Guid[] tvIds)
    {
        using var response = await InviteAsync(app, passkey, new { displayName = "Alice", permissions = TvOnly, tvIds });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        return (body.GetProperty("id").GetGuid(), body.GetProperty("token").GetString()!);
    }

    private static async Task<Guid> AcceptAsync(TvApp app, string token)
    {
        var email = GuestSeed.NewEmail();
        using var response = await GuestSeed.AcceptAsync(app.Client, token, email, GuestSeed.NewPassword());
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await GuestSeed.WaitForIdentityOutboxAsync(app.Database);
        await using var identity = app.Identity();
        return await identity.Users.Where(u => u.Email == email).Select(u => u.Id).SingleAsync(Ct);
    }

    private static async Task<List<Guid>> AccessAsync(TvApp app, Guid userId)
    {
        using var response = await app.GetAsync($"/api/v1/tv/tvs/access?userId={userId}");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items")[0].GetProperty("tvIds").EnumerateArray().Select(id => id.GetGuid())];
    }

    private static async Task<List<Guid>> MembershipsAsync(TvApp app, Guid userId)
    {
        await using var db = app.Db();
        return await db.TvMembers.Where(m => m.UserId == userId).Select(m => m.TvId).ToListAsync(Ct);
    }

    private static async Task<Guid> DefaultTvAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct);
    }

    private static async Task<JsonElement> ListedAsync(TvApp app, Guid inviteId)
    {
        using var response = await app.GetAsync(InvitesRoute);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).EnumerateArray().Single(i => i.GetProperty("id").GetGuid() == inviteId);
    }

    private static async Task DeliverAsync(TvApp app, GuestInviteTvsShared notice)
    {
        await using var scope = app.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetServices<IIntegrationEventHandler<GuestInviteTvsShared>>().Single().HandleAsync(notice, Ct);
    }

    [Fact]
    public async Task Accept_SharesExactlyTheChosenTvs_AndTheListAndTheHistoryTellWhich()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var chosen = await AddTvAsync(app, administrator, "PC do Quarto");
        var other = await AddTvAsync(app, administrator, "PC da Sala");

        var (inviteId, token) = await InvitedAsync(app, passkey, chosen, chosen);
        var guest = await AcceptAsync(app, token);

        (await AccessAsync(app, guest)).Should().Equal(chosen);
        (await AccessAsync(app, guest)).Should().NotContain(other);
        (await ListedAsync(app, inviteId)).GetProperty("tvIds").EnumerateArray().Select(id => id.GetGuid()).Should().Equal(chosen);
        await using var identity = app.Identity();
        (await identity.LoginAudit.SingleAsync(a => a.Event == AuditEvents.GuestInviteCreated, Ct)).Detail
            .Should().Be($"{inviteId:N}|module:tv,tv:control,tvs=1", "repeated ids count once");
        await using var db = app.Db();
        (await db.Set<OutboxMessage>().AnyAsync(m => m.Type == TvDirectAccessRemoved.EventType, Ct))
            .Should().BeFalse("a first membership takes no other TV away");
    }

    [Fact]
    public async Task Create_WithATvThatIsNotTheirs_IsRefusedWithOneAnswer_AndStoresNothing()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var neighbour = await app.NewGuestAsync("Vizinha", TvOnly, 41);
        var mine = await AddTvAsync(app, administrator, "PC do Quarto");
        var theirs = await AddTvAsync(app, neighbour.UserId, "PC da Vizinha");
        var removed = await AddTvAsync(app, administrator, "PC antigo");
        await app.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE id = '{removed}'");
        await using var identity = app.Identity();
        var before = await identity.GuestInvites.CountAsync(Ct);

        var answers = new List<string>();
        foreach (var tv in new[] { theirs, removed, Guid.NewGuid() })
        {
            using var response = await InviteAsync(app, passkey, new { displayName = "Alice", permissions = TvOnly, tvIds = new[] { mine, tv } });
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            var body = await TvApp.JsonAsync(response);
            body.GetProperty("type").GetString().Should().EndWith("invite-tv-unavailable");
            answers.Add(string.Join('|', body.EnumerateObject().Where(p => p.Name != "traceId").Select(p => p.ToString())));
        }

        answers.Distinct().Should().ContainSingle("nothing tells that the TV of someone else exists");
        (await identity.GuestInvites.CountAsync(Ct)).Should().Be(before);
    }

    [Fact]
    public async Task Create_WithTvsButNoTvModule_OrWithTooMany_IsRefused()
    {
        var (app, passkey, _) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var tv = await DefaultTvAsync(app);

        using var noModule = await InviteAsync(app, passkey, new { displayName = "Alice", permissions = TrainingOnly, tvIds = new[] { tv } });
        using var tooMany = await InviteAsync(app, passkey, new
        {
            displayName = "Alice",
            permissions = TvOnly,
            tvIds = Enumerable.Range(0, GuestInvite.MaxTvs + 1).Select(_ => Guid.NewGuid()),
        });

        noModule.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TvApp.JsonAsync(noModule)).GetProperty("type").GetString().Should().EndWith("invite-tvs-need-module");
        tooMany.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TvApp.JsonAsync(tooMany)).GetProperty("errors").TryGetProperty("tvIds", out _).Should().BeTrue();
    }

    [Fact]
    public async Task Create_WithoutTheField_SharesNoTv()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        await AddTvAsync(app, administrator, "PC do Quarto");
        using var response = await InviteAsync(app, passkey, new { displayName = "Alice", permissions = TvOnly });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var invite = await TvApp.JsonAsync(response);

        var guest = await AcceptAsync(app, invite.GetProperty("token").GetString()!);

        (await AccessAsync(app, guest)).Should().BeEmpty();
        (await MembershipsAsync(app, guest)).Should().BeEmpty();
        (await ListedAsync(app, invite.GetProperty("id").GetGuid())).GetProperty("tvIds").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public async Task Accept_AfterATvChangedOwnerOrWasRemoved_SkipsIt_AndSharesTheOthers()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var neighbour = await app.NewGuestAsync("Vizinha", TvOnly, 41);
        var kept = await AddTvAsync(app, administrator, "PC do Quarto");
        var moved = await AddTvAsync(app, administrator, "PC da Sala");
        var removed = await AddTvAsync(app, administrator, "PC antigo");
        var (_, token) = await InvitedAsync(app, passkey, kept, moved, removed);
        await GiveAsync(app, moved, neighbour.UserId);
        await app.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE id = '{removed}'");

        var guest = await AcceptAsync(app, token);

        (await MembershipsAsync(app, guest)).Should().Equal(kept);
        (await AccessAsync(app, guest)).Should().Equal(kept);
    }

    [Fact]
    public async Task TwoAcceptancesAtOnce_AndARepeatedDelivery_LeaveOneMembership_AndARemovalStays()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var first = await AddTvAsync(app, administrator, "PC do Quarto");
        var second = await AddTvAsync(app, administrator, "PC da Sala");
        var (_, token) = await InvitedAsync(app, passkey, first, second);

        var statuses = await Task.WhenAll(Enumerable.Range(0, 2).Select(async _ =>
        {
            using var response = await GuestSeed.AcceptAsync(app.Client, token, GuestSeed.NewEmail(), GuestSeed.NewPassword());
            return response.StatusCode;
        }));
        await GuestSeed.WaitForIdentityOutboxAsync(app.Database);

        statuses.Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.Gone]);
        await using var identity = app.Identity();
        var guest = await identity.Users.Where(u => u.Role != "owner").Select(u => u.Id).SingleAsync(Ct);
        var notice = new GuestInviteTvsShared(Guid.NewGuid(), app.Time.GetUtcNow(), guest, administrator, [first, second]);
        await Task.WhenAll(DeliverAsync(app, notice), DeliverAsync(app, notice));
        (await MembershipsAsync(app, guest)).Should().BeEquivalentTo([first, second]);

        await RemoveMembersAsync(first);
        await DeliverAsync(app, notice);
        (await MembershipsAsync(app, guest)).Should().Equal([second], "a person took the account out of the first TV");

        await RemoveMembersAsync(second);
        await DeliverAsync(app, notice);
        (await MembershipsAsync(app, guest)).Should().BeEmpty();

        async Task RemoveMembersAsync(Guid tv)
        {
            await app.ConfirmOwnerActionAsync(passkey, "tv.bind-agent");
            using var response = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/tvs/{tv}/members", new { userIds = Array.Empty<Guid>() });
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }

    [Fact]
    public async Task TwoFirstDeliveriesAtOnce_LeaveOneMembership()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var tv = await AddTvAsync(app, administrator, "PC do Quarto");
        var guest = await app.NewGuestAsync("Alice", TvOnly, 41);
        var notice = new GuestInviteTvsShared(Guid.NewGuid(), app.Time.GetUtcNow(), guest.UserId, administrator, [tv]);

        // Both are held at the lock and let go together: neither can finish before the other starts.
        await using (var gate = app.Db())
        {
            await using var hold = await gate.Database.BeginTransactionAsync(Ct);
            await TvMembershipLedger.LockAsync(gate, Ct);
            var deliveries = Task.WhenAll(DeliverAsync(app, notice), DeliverAsync(app, notice));
            await TvApp.WaitUntilAsync(
                async () => await gate.Database.SqlQuery<int>(
                    $"SELECT count(*)::int AS \"Value\" FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())")
                    .SingleAsync(Ct) == 2,
                "both deliveries waiting");
            await hold.CommitAsync(Ct);
            await deliveries;
        }

        (await MembershipsAsync(app, guest.UserId)).Should().Equal(tv);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Delivery_AfterTheLastConversion_TakesBackTheDefaultTv_ThatTheInviteDoesNotShare(bool stillOwned)
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var neighbour = await app.NewGuestAsync("Vizinha", TvOnly, 41);
        var chosen = await AddTvAsync(app, stillOwned ? administrator : neighbour.UserId, "PC do Quarto");
        // The account exists and its event is still on the way: the conversion takes it for one that follows the default TV.
        var guest = await app.NewGuestAsync("Alice", TvOnly, 42);
        await app.ConvertImplicitAccessAsync();
        (await MembershipsAsync(app, guest.UserId)).Should().Equal(await DefaultTvAsync(app));
        var notice = new GuestInviteTvsShared(Guid.NewGuid(), app.Time.GetUtcNow(), guest.UserId, administrator, [chosen]);

        await DeliverAsync(app, notice);
        await DeliverAsync(app, notice);

        (await MembershipsAsync(app, guest.UserId)).Should().Equal(stillOwned ? [chosen] : []);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.AnyAsync(o => o.UserId == guest.UserId, Ct)).Should().Be(!stillOwned);
        var closed = await db.Set<OutboxMessage>().SingleAsync(m => m.Type == TvDirectAccessRemoved.EventType, Ct);
        closed.Payload.Should().Contain(TvApp.AgentSlug).And.Contain(guest.UserId.ToString());
    }

    [Fact]
    public async Task RevokedOrExpiredInvite_SharesNothing()
    {
        var (app, passkey, administrator) = await StartAsync(postgres);
        await using var appScope = app;
        using var passkeyScope = passkey;
        var tv = await AddTvAsync(app, administrator, "PC do Quarto");
        var (revokedId, revoked) = await InvitedAsync(app, passkey, tv);
        var (expiredId, expired) = await InvitedAsync(app, passkey, tv);
        using (var revoke = await app.SendAsync(HttpMethod.Post, $"{InvitesRoute}/{revokedId}/revoke"))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await app.ExecuteSqlAsync($"UPDATE identity.guest_invites SET expires_at = created_at WHERE id = '{expiredId}'");

        foreach (var token in new[] { revoked, expired })
        {
            using var response = await GuestSeed.AcceptAsync(app.Client, token, GuestSeed.NewEmail(), GuestSeed.NewPassword());
            response.StatusCode.Should().Be(HttpStatusCode.Gone);
        }

        await using var identity = app.Identity();
        (await identity.Set<OutboxMessage>().AnyAsync(m => m.Type == GuestInviteTvsShared.EventType, Ct)).Should().BeFalse();
        await using var db = app.Db();
        (await db.TvMembers.AnyAsync(m => m.TvId == tv, Ct)).Should().BeFalse();
    }
}
