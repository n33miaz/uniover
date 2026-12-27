using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Features.Sharing;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The owner of a TV gives it to another account by a single-use link, without seeing any account (ADR 0043, step e).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvShareLinkTests(PostgresFixture postgres)
{
    private const string AcceptUrl = "/api/v1/tv/share-links/accept";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AnOwnerWhoIsNotTheAdministrator_SharesByLink_AndWhoAcceptsUsesTheTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 160);
        var other = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 161);
        (await SeenAsync(app, other)).Should().BeEmpty();

        var (_, secret) = await CreateAsync(app, owner, tv);
        using (var accepted = await AcceptAsync(app, other, secret))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(accepted)).GetProperty("tvId").GetGuid().Should().Be(tv);
        }

        (await SeenAsync(app, other)).Should().Equal(tv);
        using var rename = await app.SendAsync(
            HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", new { name = "Minha" }, other.Login.AccessToken);
        rename.StatusCode.Should().Be(HttpStatusCode.NotFound, "who was given a TV uses it and does not manage it");

        await using var db = app.Db();
        var trail = await db.CommandAudit.AsNoTracking().Where(a => a.TvId == tv && a.Command.StartsWith("tv.share.")).ToListAsync(Ct);
        trail.Select(a => (a.Command, a.UserId)).Should().BeEquivalentTo(
            [("tv.share.create", owner.UserId), ("tv.share.accept", other.UserId)]);
        trail.Should().NotContain(a => a.Detail != null && a.Detail.Contains(secret));
    }

    [Fact]
    public async Task ALinkThatCannotBeAccepted_AnswersAsAnUnknownOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 162);
        var first = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 163);
        var second = await app.NewGuestAsync("Primo", TvRouteOwnership.TvOnly, 164);
        using var unknown = await AcceptAsync(app, second, new string('A', 43));
        unknown.StatusCode.Should().Be(HttpStatusCode.Gone);

        var (_, used) = await CreateAsync(app, owner, tv);
        using (var accepted = await AcceptAsync(app, first, used))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await ShouldBeAsUnknownAsync(second, used, "used");
        await ShouldBeAsUnknownAsync(first, used, "used by the same account");

        var (expiredId, expired) = await CreateAsync(app, owner, tv);
        await app.ExecuteSqlAsync($"UPDATE tv.tv_share_links SET expires_at = created_at - interval '1 second' WHERE id = '{expiredId}'");
        await ShouldBeAsUnknownAsync(second, expired, "expired");

        var (revokedId, revoked) = await CreateAsync(app, owner, tv);
        using (var revoke = await app.SendAsync(
            HttpMethod.Delete, $"{LinksUrl(tv)}/{revokedId}", bearer: owner.Login.AccessToken))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await ShouldBeAsUnknownAsync(second, revoked, "revoked");

        var (_, open) = await CreateAsync(app, owner, tv);
        await ShouldBeAsUnknownAsync(owner, open, "the own link");
        await ShouldBeAsUnknownAsync(second, "not a secret", "malformed");
        await ShouldBeAsUnknownAsync(second, null, "missing");

        // The PC, and with it the TV, now belongs to somebody else.
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.Where(a => a.PairedBy == owner.UserId)
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, first.UserId), Ct);
        }

        await ShouldBeAsUnknownAsync(second, open, "the creator no longer owns the TV");
        (await SeenAsync(app, second)).Should().BeEmpty();

        async Task ShouldBeAsUnknownAsync(GuestSession person, string? secret, string why)
        {
            using var actual = await AcceptAsync(app, person, secret);
            actual.StatusCode.Should().Be(unknown.StatusCode, why);
            actual.Content.Headers.ContentType.Should().Be(unknown.Content.Headers.ContentType, why);
            (await TvRouteOwnership.BodyAsync(actual)).Should().Be(await TvRouteOwnership.BodyAsync(unknown), why);
        }
    }

    [Theory]
    [InlineData("revoke")]
    [InlineData("pause")]
    public async Task ALinkOfARemovedOrPausedAccount_BringsNobodyIn(string how)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 190);
        var other = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 191);
        var (_, secret) = await CreateAsync(app, owner, tv);
        using var unknown = await AcceptAsync(app, other, new string('A', 43));
        using (var ended = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{owner.UserId}/{how}"))
        {
            ended.IsSuccessStatusCode.Should().BeTrue();
        }

        using var actual = await AcceptAsync(app, other, secret);

        actual.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await TvRouteOwnership.BodyAsync(actual)).Should().Be(await TvRouteOwnership.BodyAsync(unknown));
        if (how == "pause")
        {
            using var resumed = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{owner.UserId}/resume");
            resumed.IsSuccessStatusCode.Should().BeTrue();
            using var again = await AcceptAsync(app, other, secret);
            again.StatusCode.Should().Be(HttpStatusCode.OK);
        }
    }

    /// <summary>An account from before the modules were granted one by one: the list of who uses a module always has it.</summary>
    [Theory]
    [InlineData("module", HttpStatusCode.Gone)]
    [InlineData("module, pause", HttpStatusCode.Gone)]
    [InlineData("pause", HttpStatusCode.Gone)]
    [InlineData("nothing", HttpStatusCode.OK)]
    public async Task ALinkOfAnOlderAccount_BringsSomebodyInOnlyWhileItHasTheModule(string lost, HttpStatusCode expected)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 192);
        var other = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 193);
        await app.ExecuteSqlAsync($"UPDATE identity.users SET predates_module_invites = true WHERE id = '{owner.UserId}'");
        var (_, secret) = await CreateAsync(app, owner, tv);
        if (lost.Contains("module", StringComparison.Ordinal))
        {
            await TvDefaultForNewAccountsTests.SetPermissionsAsync(app, owner.UserId, ["module:training"]);
        }

        if (lost.Contains("pause", StringComparison.Ordinal))
        {
            using var paused = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{owner.UserId}/pause");
            paused.IsSuccessStatusCode.Should().BeTrue();
        }

        using var actual = await AcceptAsync(app, other, secret);

        actual.StatusCode.Should().Be(expected);
    }

    [Fact]
    public async Task WhoDoesNotOwnTheTv_GetsNotFound_OnCreateListAndRevoke()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 165);
        var member = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 166);
        await TvRouteOwnership.ShareAsync(app, tv, member.UserId);
        await TvRouteOwnership.ShareAsync(app, tv, await TvRouteOwnership.AdministratorIdAsync(app));
        var (linkId, _) = await CreateAsync(app, owner, tv);

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, member);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);

        foreach (var bearer in new[] { member.Login.AccessToken, "" })
        {
            foreach (var (method, suffix) in new[] { (HttpMethod.Post, ""), (HttpMethod.Get, ""), (HttpMethod.Delete, $"/{linkId}") })
            {
                using var actual = await app.SendAsync(method, LinksUrl(tv) + suffix, bearer: bearer);
                using var expected = await app.SendAsync(method, LinksUrl(Guid.NewGuid()) + suffix, bearer: bearer);
                actual.StatusCode.Should().Be(HttpStatusCode.NotFound);
                expected.StatusCode.Should().Be(HttpStatusCode.NotFound);
                (await TvRouteOwnership.BodyAsync(actual)).Should().Be(await TvRouteOwnership.BodyAsync(expected));
            }
        }

        (await LinksAsync(app, owner, tv)).Should().ContainSingle(l => l.GetProperty("id").GetGuid() == linkId);
    }

    [Fact]
    public async Task ALinkOfAnotherTv_IsNotRevokedThroughAnOwnTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 167);
        var (other, otherTv) = await OwnerAsync(app, 168, "TV da Cunhada");
        var (linkId, _) = await CreateAsync(app, owner, tv);

        using var revoke = await app.SendAsync(HttpMethod.Delete, $"{LinksUrl(otherTv)}/{linkId}", bearer: other.Login.AccessToken);

        revoke.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await LinksAsync(app, owner, tv)).Should().ContainSingle();
    }

    [Fact]
    public async Task CreatingALink_AsksForTheConfirmationOfTheRole()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var owner = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 169);
        var tv = await TvRouteOwnership.TvOfAsync(app, owner.UserId);

        using var guest = await app.PostAsync(LinksUrl(tv), bearer: owner.Login.AccessToken);
        await TvRouteOwnership.ShouldAskForAsync(guest, TvRouteOwnership.PasswordAction);
        using var administrator = await app.PostAsync(LinksUrl(await TvRouteOwnership.HouseTvAsync(app)));
        await TvRouteOwnership.ShouldAskForAsync(administrator, TvRouteOwnership.PasskeyAction);

        (await LinksAsync(app, owner, tv)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheSecret_IsReturnedOnce_AndTheLiveLinksPerTvAreLimited()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 170);
        var created = new List<(Guid Id, string Secret)>();
        for (var i = 0; i < 5; i++)
        {
            created.Add(await CreateAsync(app, owner, tv));
        }

        using (var refused = await app.PostAsync(LinksUrl(tv), bearer: owner.Login.AccessToken))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        created.Should().OnlyContain(l => l.Secret.Length == 43);
        var listed = await LinksAsync(app, owner, tv);
        listed.Select(l => l.GetProperty("id").GetGuid()).Should().BeEquivalentTo(created.Select(l => l.Id));
        listed.Should().OnlyContain(l => l.EnumerateObject().All(p => p.Name == "id" || p.Name == "createdAt" || p.Name == "expiresAt"));
        (listed[0].GetProperty("expiresAt").GetDateTimeOffset() - listed[0].GetProperty("createdAt").GetDateTimeOffset())
            .Should().Be(TimeSpan.FromHours(48));

        using (var revoke = await app.SendAsync(HttpMethod.Delete, $"{LinksUrl(tv)}/{created[0].Id}", bearer: owner.Login.AccessToken))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await CreateAsync(app, owner, tv);
        (await app.TvFingerprintAsync()).Should().NotContain(created[1].Secret);
    }

    [Fact]
    public async Task TheMemberList_NamesOnlyTheMembersOfThatTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 171);
        var member = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 172);
        await app.NewHouseGuestAsync("Primo", TvRouteOwnership.TvOnly, 173);
        await TvRouteOwnership.ShareAsync(app, tv, member.UserId);
        await using var identity = app.Identity();
        var name = await identity.Users.Where(u => u.Id == member.UserId).Select(u => u.DisplayName).SingleAsync(Ct);

        using var response = await app.GetAsync($"{TvRouteOwnership.TvsUrl}/{tv}/members", owner.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("userIds").EnumerateArray().Select(u => u.GetGuid()).Should().Equal(member.UserId);
        body.GetProperty("members").EnumerateArray()
            .Select(m => (m.GetProperty("userId").GetGuid(), m.GetProperty("displayName").GetString()))
            .Should().Equal((member.UserId, name));
    }

    [Fact]
    public async Task AnAccountTakenOutOfTheTv_SeesItAgainAfterANewLink()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 174);
        var other = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 175);
        await TvRouteOwnership.ShareAsync(app, tv, other.UserId);
        await RemoveEveryoneAsync(app, owner, tv);

        (await SeenAsync(app, other)).Should().BeEmpty();
        app.Time.Advance(TimeSpan.FromSeconds(1));
        var (_, secret) = await CreateAsync(app, owner, tv);
        using var accepted = await AcceptAsync(app, other, secret);

        accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        (await SeenAsync(app, other)).Should().Equal(tv);
        await using var db = app.Db();
        (await db.TvMemberOptOuts.AnyAsync(o => o.UserId == other.UserId, Ct)).Should().BeFalse();
        (await db.TvMemberRemovals.AnyAsync(r => r.UserId == other.UserId, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task AnAccountTakenOutOfTheTv_IsRefusedByALinkCreatedBefore()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 182);
        var other = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 183);
        var (_, first) = await CreateAsync(app, owner, tv);
        var (_, second) = await CreateAsync(app, owner, tv);
        using (var accepted = await AcceptAsync(app, other, first))
        {
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        app.Time.Advance(TimeSpan.FromSeconds(1));
        await RemoveEveryoneAsync(app, owner, tv);
        using var unknown = await AcceptAsync(app, other, new string('A', 43));
        using var refused = await AcceptAsync(app, other, second);

        refused.StatusCode.Should().Be(HttpStatusCode.Gone);
        refused.Content.Headers.ContentType.Should().Be(unknown.Content.Headers.ContentType);
        (await TvRouteOwnership.BodyAsync(refused)).Should().Be(await TvRouteOwnership.BodyAsync(unknown));
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().BeEmpty();
        (await SeenAsync(app, other)).Should().BeEmpty();
        await using var db = app.Db();
        (await db.TvMemberRemovals.AnyAsync(r => r.TvId == tv && r.UserId == other.UserId, Ct)).Should().BeTrue();
    }

    [Fact]
    public async Task ARemoval_DoesNotEndAnOlderLinkForAnotherAccount()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 184);
        var removed = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 185);
        var another = await app.NewGuestAsync("Primo", TvRouteOwnership.TvOnly, 186);
        await TvRouteOwnership.ShareAsync(app, tv, removed.UserId);
        var (_, secret) = await CreateAsync(app, owner, tv);
        app.Time.Advance(TimeSpan.FromSeconds(1));
        await RemoveEveryoneAsync(app, owner, tv);
        using (var refused = await AcceptAsync(app, removed, secret))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Gone);
        }

        using var accepted = await AcceptAsync(app, another, secret);

        accepted.StatusCode.Should().Be(HttpStatusCode.OK, "a refused attempt does not use the link up");
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().Equal(another.UserId);
    }

    [Fact]
    public async Task AMemberWhoAccepts_StaysAMember_AndUsesTheLinkUp()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 176);
        var member = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 177);
        await TvRouteOwnership.ShareAsync(app, tv, member.UserId);
        var (_, secret) = await CreateAsync(app, owner, tv);

        using var accepted = await AcceptAsync(app, member, secret);

        accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().Equal(member.UserId);
        (await LinksAsync(app, owner, tv)).Should().BeEmpty();
    }

    [Fact]
    public async Task TwoAccountsAcceptingAtOnce_OnlyOneGetsTheTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 178);
        var first = await app.NewGuestAsync("Cunhada", TvRouteOwnership.TvOnly, 179);
        var second = await app.NewGuestAsync("Primo", TvRouteOwnership.TvOnly, 180);
        var (_, secret) = await CreateAsync(app, owner, tv);

        var answers = await Task.WhenAll(AcceptAsync(app, first, secret), AcceptAsync(app, second, secret));

        answers.Select(a => a.StatusCode).Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.Gone]);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().ContainSingle();
        foreach (var answer in answers)
        {
            answer.Dispose();
        }
    }

    [Fact]
    public async Task TheCleanup_DeletesOnlyLinksThatEndedLongAgo_AndDeletingTheTvDeletesItsLinks()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (owner, tv) = await OwnerAsync(app, 181);
        var (oldId, _) = await CreateAsync(app, owner, tv);
        var (recentId, _) = await CreateAsync(app, owner, tv);
        var (liveId, _) = await CreateAsync(app, owner, tv);
        var now = app.Time.GetUtcNow();
        await app.ExecuteSqlAsync($"UPDATE tv.tv_share_links SET expires_at = '{now.AddDays(-31):O}' WHERE id = '{oldId}'");
        await app.ExecuteSqlAsync($"UPDATE tv.tv_share_links SET used_at = '{now.AddDays(-29):O}' WHERE id = '{recentId}'");

        await using var db = app.Db();
        (await TvShareLinkCleanup.RunAsync(db, app.Time, new TvModuleOptions().ShareLinkRetention, Ct)).Should().Be(1);
        (await db.TvShareLinks.Select(l => l.Id).ToListAsync(Ct)).Should().BeEquivalentTo([recentId, liveId]);

        using var deleted = await app.SendAsync(HttpMethod.Delete, $"{TvRouteOwnership.TvsUrl}/{tv}", bearer: owner.Login.AccessToken);
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await db.TvShareLinks.AnyAsync(Ct)).Should().BeFalse();
    }

    private static string LinksUrl(Guid tv) => $"{TvRouteOwnership.TvsUrl}/{tv}/share-links";

    /// <summary>A guest with a TV of their own who has just confirmed with the password.</summary>
    private static async Task<(GuestSession Owner, Guid Tv)> OwnerAsync(TvApp app, int ip, string name = "TV do Sogro")
    {
        var owner = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, ip);
        var tv = await TvRouteOwnership.TvOfAsync(app, owner.UserId, name);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, owner);
        return (owner, tv);
    }

    private static async Task<(Guid Id, string Secret)> CreateAsync(TvApp app, GuestSession owner, Guid tv)
    {
        using var response = await app.PostAsync(LinksUrl(tv), bearer: owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await TvApp.JsonAsync(response);
        return (body.GetProperty("id").GetGuid(), body.GetProperty("secret").GetString()!);
    }

    private static async Task RemoveEveryoneAsync(TvApp app, GuestSession owner, Guid tv)
    {
        using var emptied = await app.SendAsync(
            HttpMethod.Put, $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds = Array.Empty<Guid>() }, owner.Login.AccessToken);
        emptied.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static Task<HttpResponseMessage> AcceptAsync(TvApp app, GuestSession person, string? secret) =>
        app.PostAsync(AcceptUrl, new { secret }, person.Login.AccessToken);

    private static async Task<List<JsonElement>> LinksAsync(TvApp app, GuestSession owner, Guid tv)
    {
        using var response = await app.GetAsync(LinksUrl(tv), owner.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()];
    }

    private static async Task<List<Guid>> SeenAsync(TvApp app, GuestSession person)
    {
        using var response = await app.GetAsync(TvRouteOwnership.TvsUrl, person.Login.AccessToken);
        return [.. (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().Select(t => t.GetProperty("id").GetGuid())];
    }
}
