using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

/// <summary>
/// A chave do aparelho mantém a sessão quando o cookie sumiu ou ficou velho (ADR 0054), e só ela: quem tem só o cookie ou só a
/// chave pública não recebe nada nem tira ninguém da conta, e uma sessão encerrada nunca volta.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class DeviceRefreshTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string NewCookie(HttpResponseMessage response) =>
        IdentityApp.Cookies(response).Single(c => c.Name == "uo_rt" && !c.IsDeletion).Value;

    /// <summary>Gira o cookie num refresh comum e passa a tolerância de giro simultâneo.</summary>
    private static async Task<string> RotateAsync(IdentityApp app, string secret)
    {
        using var response = await app.RefreshRawAsync(secret);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        app.Time.Advance(TimeSpan.FromSeconds(30));
        return NewCookie(response);
    }

    private static Guid SessionOf(string accessToken) =>
        Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(accessToken).GetClaim("sid").Value);

    private static async Task AssertKeptAsync(IdentityApp app, HttpResponseMessage response, Guid family, string reason)
    {
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await IdentityApp.JsonAsync(response);
        SessionOf(body.GetProperty("accessToken").GetString()!).Should().Be(family, "a sessão é a mesma");
        body.GetProperty("expiresIn").GetInt32().Should().BePositive();
        var cookie = IdentityApp.Cookies(response).Single(c => c.Name == "uo_rt");
        cookie.Has("httponly").Should().BeTrue();

        await using var db = app.Db();
        var hash = SecretTokens.Hash(cookie.Value)!;
        var live = await db.RefreshTokens.AsNoTracking()
            .Where(t => t.FamilyId == family && t.UsedAt == null && t.RevokedAt == null).ToListAsync(Ct);
        live.Should().ContainSingle("nenhum outro token da família segue valendo").Which.TokenHash.Should().Equal(hash);
        var audit = await db.LoginAudit.AsNoTracking().SingleAsync(a => a.Event == AuditEvents.RefreshRecovered, Ct);
        audit.UserId.Should().Be(live[0].UserId);
        audit.Detail.Should().Be(reason);
        app.Logs.Lines.Should().NotContain(l => l.Contains("Session ended:", StringComparison.Ordinal), "a sessão não acabou");
    }

    /// <summary>A recusa é uma só: 401 sem cookie, sem pista e sem mudar nada em nenhuma sessão.</summary>
    private static async Task AssertRefusedAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        IdentityApp.Cookies(response).Should().BeEmpty();
        var body = await IdentityApp.JsonAsync(response);
        body.EnumerateObject().Select(p => p.Name).Where(n => n is not "traceId" and not "instance").Should().BeEquivalentTo("type", "title", "status");
        body.GetProperty("title").GetString().Should().Be("Sessão inválida ou expirada.");
    }

    private static async Task<int> ActiveTokensAsync(IdentityApp app)
    {
        await using var db = app.Db();
        return await db.RefreshTokens.CountAsync(t => t.UsedAt == null && t.RevokedAt == null, Ct);
    }

    [Theory]
    [InlineData(null, "no-cookie")]
    [InlineData("lixo", "unknown-token")]
    public async Task WithoutAKnownCookie_TheKeyKeepsTheSession(string? secret, string reason)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        app.Time.Advance(TimeSpan.FromDays(3));

        using var kept = await app.ProveDeviceAsync(device, secret);

        await AssertKeptAsync(app, kept, SessionOf(login.AccessToken), reason);
        app.Time.Advance(TimeSpan.FromMinutes(1));
        await RotateAsync(app, NewCookie(kept));
    }

    [Theory]
    [InlineData(1, "successor-used")]
    [InlineData(8 * 24 * 60, "window")]
    public async Task ACookieTwoRotationsOld_IsKeptByTheKey(int minutes, string reason)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        await RotateAsync(app, await RotateAsync(app, login.RefreshSecret));
        app.Time.Advance(TimeSpan.FromMinutes(minutes));

        // O navegador ainda não sabe: o refresh e o desafio só pedem a prova.
        (await app.RefreshRawAsync(login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await app.ChallengeRawAsync(login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Conflict);
        using var kept = await app.ProveDeviceAsync(device, login.RefreshSecret);

        await AssertKeptAsync(app, kept, SessionOf(login.AccessToken), reason);
    }

    [Fact]
    public async Task ATokenConsumedByARecovery_IsKeptByTheKey_AsChained()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        var lost = await RotateAsync(app, login.RefreshSecret);
        (await app.RecoverAsync(login.RefreshSecret, device)).StatusCode.Should().Be(HttpStatusCode.OK);
        app.Time.Advance(TimeSpan.FromSeconds(30));

        (await app.RefreshRawAsync(lost)).StatusCode.Should().Be(HttpStatusCode.Conflict);
        using var kept = await app.ProveDeviceAsync(device, lost);

        kept.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshRecovered && a.Detail == "chained", Ct)).Should().Be(1);
    }

    [Theory]
    [InlineData("refresh", "successor-used")]
    [InlineData("refresh", "window")]
    [InlineData("refresh", "chained")]
    [InlineData("refresh/challenge", "successor-used")]
    [InlineData("refresh/challenge", "window")]
    [InlineData("refresh/challenge", "chained")]
    public async Task WithoutTheProof_AnOldCookieIsAskedForItUpToTheLimit_AndThenTheSessionEnds(string route, string reason)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var old = (await app.LoginAsync(device: device)).RefreshSecret;
        var next = await RotateAsync(app, old);
        switch (reason)
        {
            case "successor-used":
                await RotateAsync(app, next);
                break;
            case "window":
                app.Time.Advance(TimeSpan.FromDays(8));
                break;
            default:
                (await app.RecoverAsync(old, device)).StatusCode.Should().Be(HttpStatusCode.OK);
                app.Time.Advance(TimeSpan.FromSeconds(30));
                old = next;
                break;
        }

        // Os dois caminhos dividem a mesma conta: o primeiro pedido é sempre um refresh comum.
        (await app.RefreshRawAsync(old)).StatusCode.Should().Be(HttpStatusCode.Conflict);
        for (var i = 1; i < RefreshPolicy.DefaultProofRequestLimit; i++)
        {
            using var asked = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/" + route, cookie: "uo_rt=" + old);
            asked.StatusCode.Should().Be(HttpStatusCode.Conflict);
            IdentityApp.Cookies(asked).Should().BeEmpty();
        }

        (await ActiveTokensAsync(app)).Should().Be(1, "ninguém saiu da conta ainda");
        using var over = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/" + route, cookie: "uo_rt=" + old);

        over.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await using var db = app.Db();
        (await db.RefreshTokens.AsNoTracking().ToListAsync(Ct)).Should().OnlyContain(t => t.RevokedReason == RevokeReasons.Reuse);
        (await db.LoginAudit.AsNoTracking().SingleAsync(a => a.Event == AuditEvents.RefreshReuseDetected, Ct)).Detail.Should().EndWith("|" + reason);
        await AssertRefusedAsync(await app.ProveDeviceAsync(device));
    }

    [Fact]
    public async Task AFamilyWithoutAKey_KeepsEndingOnTheFirstOldCookie()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var old = (await app.LoginAsync()).RefreshSecret;
        await RotateAsync(app, await RotateAsync(app, old));

        (await app.RefreshRawAsync(old)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        (await ActiveTokensAsync(app)).Should().Be(0);
    }

    [Fact]
    public async Task AStolenLiveCookie_StopsWorkingWhenTheDeviceProvesTheKey()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        var thief = await RotateAsync(app, await RotateAsync(app, login.RefreshSecret));

        using var kept = await app.ProveDeviceAsync(device, login.RefreshSecret);

        await AssertKeptAsync(app, kept, SessionOf(login.AccessToken), "successor-used");
        app.Time.Advance(TimeSpan.FromSeconds(30));
        using var refused = await app.RefreshRawAsync(thief);
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        IdentityApp.Cookies(refused).Should().BeEmpty("a cópia não recebe mais nada");
        await RotateAsync(app, NewCookie(kept));
    }

    [Theory]
    [InlineData("logout")]
    [InlineData("revoked")]
    [InlineData("password")]
    [InlineData("reuse")]
    [InlineData("disabled")]
    [InlineData("unused")]
    [InlineData("yearly")]
    public async Task ASessionThatEnded_IsNeverBroughtBack(string how)
    {
        await using var app = await IdentityApp.StartAsync(postgres, SessionLifetimes.ModuleDefaults());
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        var family = SessionOf(login.AccessToken);
        switch (how)
        {
            case "logout":
                using (var done = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: login.AccessToken))
                {
                    done.StatusCode.Should().Be(HttpStatusCode.NoContent);
                }

                break;
            case "revoked":
                var other = await app.LoginAsync();
                using (var done = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/sessions/{family}/revoke", bearer: other.AccessToken))
                {
                    done.StatusCode.Should().Be(HttpStatusCode.NoContent);
                }

                break;
            case "password":
                var changer = await app.LoginAsync();
                using (var done = await app.SendAsync(
                    HttpMethod.Post, "/api/v1/identity/me/password",
                    new { currentPassword = app.OwnerPassword, newPassword = IdentityApp.NewPassword() }, bearer: changer.AccessToken))
                {
                    done.IsSuccessStatusCode.Should().BeTrue();
                }

                break;
            case "reuse":
                await RotateAsync(app, login.RefreshSecret);
                (await app.RefreshWithProofAsync(login.RefreshSecret, null, "errada")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
                break;
            case "disabled":
                await using (var db = app.Db())
                {
                    await db.Users.ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, app.Time.GetUtcNow()), Ct);
                }

                break;
            case "unused":
                app.Time.Advance(TimeSpan.FromDays(60));
                break;
            default:
                var secret = login.RefreshSecret;
                for (var day = 0; day < 350; day += 50)
                {
                    app.Time.Advance(TimeSpan.FromDays(50));
                    secret = await RotateAsync(app, secret);
                }

                app.Time.Advance(TimeSpan.FromDays(15));
                break;
        }

        await using var before = app.Db();
        var tokens = await before.RefreshTokens.CountAsync(Ct);

        await AssertRefusedAsync(await app.ProveDeviceAsync(device));
        await AssertRefusedAsync(await app.ProveDeviceAsync(device));

        (await before.RefreshTokens.CountAsync(Ct)).Should().Be(tokens, "nenhum token novo");
        (await before.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshRecovered, Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task APausedGuest_IsRefusedLikeAnyOther_EvenAfterTheAccountIsResumed(bool resumed)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var (_, invite) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());
        using var accepted = await GuestSeed.AcceptAsync(app.Client, invite, GuestSeed.NewEmail(), GuestSeed.NewPassword(), device: device);
        accepted.IsSuccessStatusCode.Should().BeTrue();
        Guid guest;
        await using (var db = app.Db())
        {
            guest = (await db.Users.SingleAsync(u => u.Role == AccountRoles.Guest, Ct)).Id;
        }

        var owner = await app.LoginAsync();
        foreach (var action in resumed ? new[] { "pause", "resume" } : ["pause"])
        {
            using var done = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{guest}/{action}", bearer: owner.AccessToken);
            done.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await AssertRefusedAsync(await app.ProveDeviceAsync(device));
    }

    [Theory]
    [InlineData("twice")]
    [InlineData("late")]
    [InlineData("other-key-challenge")]
    [InlineData("other-key-signature")]
    [InlineData("other-route-signature")]
    [InlineData("other-route-challenge")]
    [InlineData("unknown-key")]
    [InlineData("garbage")]
    public async Task AProofThatDoesNotHold_IsRefusedTheSameWay_AndEndsNothing(string kind)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        using var stranger = new TestDevice();
        var login = await app.LoginAsync(device: device);
        var family = SessionOf(login.AccessToken).ToString("N");
        var current = await RotateAsync(app, login.RefreshSecret);
        var challenge = await app.DeviceChallengeAsync(device);
        var (key, proof) = (device.PublicKey, device.SignForDevice(challenge));
        switch (kind)
        {
            case "twice":
                using (var first = await app.DeviceRefreshRawAsync(key, challenge, proof))
                {
                    current = NewCookie(first);
                }

                break;
            case "late":
                app.Time.Advance(TimeSpan.FromMinutes(3));
                break;
            case "other-key-challenge":
                challenge = await app.DeviceChallengeAsync(stranger);
                proof = device.SignForDevice(challenge);
                break;
            case "other-key-signature":
                proof = stranger.SignForDevice(challenge, device.PublicKey);
                break;
            case "other-route-signature":
                proof = device.Sign(family, challenge);
                break;
            case "other-route-challenge":
                (challenge, _) = await app.ChallengeAsync(login.RefreshSecret);
                proof = device.SignForDevice(challenge);
                break;
            case "unknown-key":
                challenge = await app.DeviceChallengeAsync(stranger);
                (key, proof) = (stranger.PublicKey, stranger.SignForDevice(challenge));
                break;
            default:
                (key, challenge, proof) = ("lixo", "lixo", "lixo");
                break;
        }

        await AssertRefusedAsync(await app.DeviceRefreshRawAsync(key, challenge, proof));

        (await ActiveTokensAsync(app)).Should().Be(1, "uma prova errada não encerra a sessão de ninguém");
        app.Time.Advance(TimeSpan.FromSeconds(10));
        await RotateAsync(app, current);
    }

    [Fact]
    public async Task AProofMadeForTheDeviceRoute_IsNotAcceptedByTheRecoveryOfTheCookie()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var old = (await app.LoginAsync(device: device)).RefreshSecret;
        await RotateAsync(app, old);
        var (challenge, _) = await app.ChallengeAsync(old);

        using var response = await app.RefreshWithProofAsync(old, challenge, device.SignForDevice(challenge));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task TheChallenge_IsTheSameForAKnownAndForAnUnknownKey_AndTouchesNoSession()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        using var stranger = new TestDevice();
        var old = (await app.LoginAsync(device: device)).RefreshSecret;
        await RotateAsync(app, old);
        var (pending, family) = await app.ChallengeAsync(old);

        using var known = await app.DeviceChallengeRawAsync(device.PublicKey);
        using var unknown = await app.DeviceChallengeRawAsync(stranger.PublicKey);

        known.StatusCode.Should().Be(HttpStatusCode.OK);
        unknown.StatusCode.Should().Be(HttpStatusCode.OK);
        var (a, b) = (await IdentityApp.JsonAsync(known), await IdentityApp.JsonAsync(unknown));
        a.EnumerateObject().Select(p => p.Name).Should().Equal("challenge", "expiresIn").And.Equal(b.EnumerateObject().Select(p => p.Name));
        a.GetProperty("challenge").GetString()!.Length.Should().Be(b.GetProperty("challenge").GetString()!.Length);
        a.GetProperty("expiresIn").GetInt32().Should().Be(120).And.Be(b.GetProperty("expiresIn").GetInt32());

        // Quem só sabe a chave pública não atrapalha uma recuperação do aparelho que já começou.
        (await app.RefreshWithProofAsync(old, pending, device.Sign(family, pending))).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task BothRoutes_AskForTheClientHeader_AndTheChallengeForAKey()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();

        (await app.DeviceChallengeRawAsync(device.PublicKey, clientHeader: false)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await app.DeviceRefreshRawAsync(device.PublicKey, "a", "b", clientHeader: false)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await app.DeviceChallengeRawAsync(null)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await app.DeviceChallengeRawAsync("lixo")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TwoProofsAtTheSameTime_HaveOneWinner_AndNoSessionIsLost(bool sameChallenge)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        await app.LoginAsync(device: device);
        var first = await app.DeviceChallengeAsync(device);
        var second = sameChallenge ? first : await app.DeviceChallengeAsync(device);
        await RotationHold.InstallAsync(app);

        var one = app.DeviceRefreshRawAsync(device.PublicKey, first, device.SignForDevice(first));
        await RotationHold.WaitUntilPausedAsync(app);
        using var loser = await app.DeviceRefreshRawAsync(device.PublicKey, second, device.SignForDevice(second));
        using var winner = await one;

        winner.StatusCode.Should().Be(HttpStatusCode.OK);
        loser.StatusCode.Should().Be(sameChallenge ? HttpStatusCode.Unauthorized : HttpStatusCode.Conflict);
        IdentityApp.Cookies(loser).Should().BeEmpty();
        (await ActiveTokensAsync(app)).Should().Be(1);
        app.Time.Advance(TimeSpan.FromSeconds(30));
        await RotateAsync(app, NewCookie(winner));
    }

    [Fact]
    public async Task SigningOut_WhileTheProofIsRotating_LeavesNoActiveToken()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        await RotationHold.InstallAsync(app);

        var proof = app.ProveDeviceAsync(device);
        await RotationHold.WaitUntilPausedAsync(app);
        using var logout = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: login.AccessToken);
        (await proof).Dispose();

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ActiveTokensAsync(app)).Should().Be(0);
        await AssertRefusedAsync(await app.ProveDeviceAsync(device));
    }

    private static Task<HttpResponseMessage> RefreshWithKeyAsync(IdentityApp app, string secret, TestDevice device) =>
        app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/refresh", cookie: "uo_rt=" + secret, extraHeaders: device.KeyHeaders());

    private static async Task<bool> AcceptedAsync(HttpResponseMessage response) =>
        (await IdentityApp.JsonAsync(response)).GetProperty("deviceKeyAccepted").GetBoolean();

    [Fact]
    public async Task ASessionWithoutAKey_GetsOneInAnOrdinaryRefresh_AndNeverChangesIt()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        using var another = new TestDevice();
        var login = await app.LoginAsync();

        using var first = await RefreshWithKeyAsync(app, login.RefreshSecret, device);
        (await AcceptedAsync(first)).Should().BeTrue();
        app.Time.Advance(TimeSpan.FromSeconds(30));
        using var second = await RefreshWithKeyAsync(app, NewCookie(first), another);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
        (await AcceptedAsync(second)).Should().BeFalse("a chave da sessão nunca muda");

        using var kept = await app.ProveDeviceAsync(device);
        await AssertKeptAsync(app, kept, SessionOf(login.AccessToken), "no-cookie");
        await AssertRefusedAsync(await app.ProveDeviceAsync(another));
    }

    [Fact]
    public async Task ARefreshWithoutAGoodKey_WorksAndRegistersNothing()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        using var none = await app.RefreshRawAsync(login.RefreshSecret);
        (await AcceptedAsync(none)).Should().BeFalse();
        app.Time.Advance(TimeSpan.FromSeconds(30));
        using var garbage = await app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/auth/refresh", cookie: "uo_rt=" + NewCookie(none),
            extraHeaders: new Dictionary<string, string> { ["X-UniOver-Device-Key"] = "lixo" });

        garbage.StatusCode.Should().Be(HttpStatusCode.OK);
        (await AcceptedAsync(garbage)).Should().BeFalse();
        await using var db = app.Db();
        (await db.RefreshDeviceKeys.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task AnOldCookieOfASessionWithoutAKey_CannotRegisterOne()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var thief = new TestDevice();
        var old = (await app.LoginAsync()).RefreshSecret;
        await RotateAsync(app, old);

        (await RefreshWithKeyAsync(app, old, thief)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        await AssertRefusedAsync(await app.ProveDeviceAsync(thief));
    }

    [Fact]
    public async Task TheKeyOfOneAccount_IsNotRegisteredForAnother()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var owner = await app.LoginAsync(device: device);
        var (_, invite) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());

        // Quem só copiou a chave pública entra com ela na própria conta: a sessão da outra pessoa não muda de dono.
        using var accepted = await GuestSeed.AcceptAsync(app.Client, invite, GuestSeed.NewEmail(), GuestSeed.NewPassword(), device: device);
        var guest = await GuestSeed.ReadLoginAsync(accepted);
        using var tried = await RefreshWithKeyAsync(app, guest.RefreshSecret, device);
        (await AcceptedAsync(tried)).Should().BeFalse();

        using var kept = await app.ProveDeviceAsync(device);
        await AssertKeptAsync(app, kept, SessionOf(owner.AccessToken), "no-cookie");
    }

    [Fact]
    public async Task TheSamePairInTwoSessions_OnlyEverMeansTheNewest()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        await app.LoginAsync(device: device);
        app.Time.Advance(TimeSpan.FromSeconds(5));
        var newest = await app.LoginAsync(device: device);
        (await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: newest.AccessToken)).StatusCode.Should().Be(HttpStatusCode.NoContent);

        // A entrada anterior, cuja resposta se perdeu, não pode reabrir a conta de quem acabou de sair.
        await AssertRefusedAsync(await app.ProveDeviceAsync(device));
    }

    [Fact]
    public async Task ADeviceThatWillProveTheKey_LeavesTheEndOfTheSessionToTheProof()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        var willProve = new Dictionary<string, string> { ["X-UniOver-Device-Proof"] = "1" };
        IEnumerable<string> Ends() => app.Logs.Lines.Where(l => l.Contains("Session ended:", StringComparison.Ordinal));

        var (unknown, _) = SecretTokens.Generate();
        foreach (var cookie in new[] { null, "uo_rt=" + unknown })
        {
            using var refused = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/refresh", cookie: cookie, extraHeaders: willProve);
            refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
            IdentityApp.Cookies(refused).Should().BeEmpty("o cookie ainda diz à prova por que a sessão acabaria");
        }

        Ends().Should().BeEmpty();
        (await app.ProveDeviceAsync(device, unknown)).StatusCode.Should().Be(HttpStatusCode.OK);
        Ends().Should().BeEmpty();

        (await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: login.AccessToken)).Dispose();
        using var over = await app.ProveDeviceAsync(device);
        over.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        Ends().Should().HaveCount(2).And.ContainSingle(l => l.Contains("reason=logout ", StringComparison.Ordinal))
            .And.ContainSingle(l => l.Contains("reason=no-cookie ", StringComparison.Ordinal));
    }

    [Fact]
    public async Task TurnedOffByConfiguration_TheKeyKeepsNothing()
    {
        await using var app = await IdentityApp.StartAsync(
            postgres, new IdentityAppOptions { Extra = new Dictionary<string, string?> { ["Modules:Identity:RefreshRecoverySeconds"] = "0" } });
        using var device = new TestDevice();
        await app.LoginAsync(device: device);

        await AssertRefusedAsync(await app.ProveDeviceAsync(device));

        (await ActiveTokensAsync(app)).Should().Be(1);
    }

    [Fact]
    public async Task AnAnswerOfTheProofThatIsLost_IsProvedAgain_WithTheCountOfTheOldCookieStartedOver()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var old = (await app.LoginAsync(device: device)).RefreshSecret;
        await RotateAsync(app, await RotateAsync(app, old));

        for (var round = 0; round < 3; round++)
        {
            for (var i = 0; i < RefreshPolicy.DefaultProofRequestLimit; i++)
            {
                (await app.RefreshRawAsync(old)).StatusCode.Should().Be(HttpStatusCode.Conflict);
            }

            (await app.ProveDeviceAsync(device, old)).StatusCode.Should().Be(HttpStatusCode.OK);
            app.Time.Advance(TimeSpan.FromSeconds(30));
        }

        (await ActiveTokensAsync(app)).Should().Be(1);
    }

    [Fact]
    public async Task ExpiredChallenges_LeaveTheDatabaseWithTheNextOne()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var stranger = new TestDevice();
        for (var i = 0; i < 3; i++)
        {
            await app.DeviceChallengeAsync(stranger);
        }

        app.Time.Advance(TimeSpan.FromMinutes(3));
        await app.DeviceChallengeAsync(stranger);

        await using var db = app.Db();
        (await db.DeviceRefreshChallenges.CountAsync(Ct)).Should().Be(1);
    }
}
