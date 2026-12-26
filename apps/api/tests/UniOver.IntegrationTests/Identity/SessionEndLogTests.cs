using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

/// <summary>Cada sessão que acaba deixa uma linha de log com o motivo e o tipo de aparelho, sem dado pessoal nem segredo.</summary>
[Collection(PostgresGroup.Name)]
public sealed class SessionEndLogTests(PostgresFixture postgres)
{
    private const string IphoneApp = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> FromIphoneAsync(
        IdentityApp app, string route, string? secret, string? bearer = null, string? challenge = null, string? proof = null, string userAgent = IphoneApp)
    {
        var headers = new Dictionary<string, string> { ["X-UniOver-Client-Env"] = "iphone;standalone" };
        if (challenge is not null)
        {
            headers["X-UniOver-Recovery-Challenge"] = challenge;
        }

        if (proof is not null)
        {
            headers["X-UniOver-Recovery-Proof"] = proof;
        }

        return app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/auth/" + route, bearer: bearer, cookie: secret is null ? null : "uo_rt=" + secret,
            userAgent: userAgent, extraHeaders: headers);
    }

    /// <summary>Uma renovação que o servidor concluiu e cuja resposta se perdeu: devolve o cookie que o aparelho nunca recebeu.</summary>
    private static async Task<string> LoseAResponseAsync(IdentityApp app, string secret)
    {
        using var rotated = await app.RefreshRawAsync(secret);
        rotated.StatusCode.Should().Be(HttpStatusCode.OK);
        app.Time.Advance(TimeSpan.FromSeconds(30));
        return NewCookie(rotated);
    }

    private static string NewCookie(HttpResponseMessage response) => IdentityApp.Cookies(response).Single(c => c.Name == "uo_rt").Value;

    private static IReadOnlyList<string> Ends(IdentityApp app) =>
        [.. app.Logs.Lines.Where(l => l.Contains("Session ended:", StringComparison.Ordinal))];

    private static void AssertSingleEnd(IdentityApp app, string reason)
    {
        var line = Ends(app).Should().ContainSingle().Which;
        line.Should().Contain($"reason={reason} browser=safari platform=iphone installed=yes");
        line.Should().NotContain(app.OwnerEmail).And.NotContain("Mozilla");
    }

    [Theory]
    [InlineData("refresh")]
    [InlineData("refresh/challenge")]
    public async Task ARotatedTokenPresentedAgain_SaysWhyItCouldNotBeRecovered(string route)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        (await app.RefreshRawAsync(login.RefreshSecret)).Dispose();
        app.Time.Advance(TimeSpan.FromSeconds(30));

        using var response = await FromIphoneAsync(app, route, login.RefreshSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        AssertSingleEnd(app, "no-key");
        Ends(app).Single().Should().NotContain(login.RefreshSecret);
    }

    [Fact]
    public async Task ASessionLeftUnused_IsExpired_AndTheYearlyLimitHasItsOwnReason()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        app.Time.Advance(TimeSpan.FromDays(61));
        (await FromIphoneAsync(app, "refresh", login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        AssertSingleEnd(app, "expired");

        await using var yearly = await IdentityApp.StartAsync(
            postgres, new IdentityAppOptions
            {
                Extra = new Dictionary<string, string?> { ["Modules:Identity:RefreshSlidingDays"] = "10", ["Modules:Identity:RefreshAbsoluteDays"] = "15" },
            });
        var first = await yearly.LoginAsync();
        yearly.Time.Advance(TimeSpan.FromDays(9));
        using var rotated = await yearly.RefreshRawAsync(first.RefreshSecret);
        var current = IdentityApp.Cookies(rotated).Single(c => c.Name == "uo_rt").Value;
        yearly.Time.Advance(TimeSpan.FromDays(7));
        (await FromIphoneAsync(yearly, "refresh", current)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        AssertSingleEnd(yearly, "absolute-limit");
    }

    [Fact]
    public async Task SigningOut_AndARevokedSession_KeepTheirOwnReasons()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        (await FromIphoneAsync(app, "logout", login.RefreshSecret, login.AccessToken)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        AssertSingleEnd(app, "logout");

        await using var other = await IdentityApp.StartAsync(postgres);
        var revoked = await other.LoginAsync();
        await using (var db = other.Db())
        {
            await db.RefreshTokens.ExecuteUpdateAsync(
                s => s.SetProperty(t => t.RevokedAt, other.Time.GetUtcNow()).SetProperty(t => t.RevokedReason, "session-revoked"),
                TestContext.Current.CancellationToken);
        }

        (await FromIphoneAsync(other, "refresh", revoked.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        AssertSingleEnd(other, "session-revoked");
    }

    [Theory]
    [InlineData(null, "no-cookie")]
    [InlineData("lixo", "unknown-token")]
    public async Task ARequestWithoutAKnownCookie_IsToldApart(string? secret, string reason)
    {
        await using var app = await IdentityApp.StartAsync(postgres);

        (await FromIphoneAsync(app, "refresh", secret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        AssertSingleEnd(app, reason);
    }

    [Fact]
    public async Task ARefreshThatWorks_AndAConflictBetweenTabs_AreNotEnds()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        (await FromIphoneAsync(app, "refresh", login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await FromIphoneAsync(app, "refresh", login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Conflict);

        Ends(app).Should().BeEmpty();
    }

    [Theory]
    [InlineData("no-proof")]
    [InlineData("bad-signature")]
    [InlineData("challenge-invalid")]
    [InlineData("challenge-replayed")]
    [InlineData("successor-used")]
    [InlineData("chained")]
    [InlineData("window")]
    public async Task ARefusedRecovery_IsLoggedOnceWithItsReason_AndTheNextTryAsReuse(string reason)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        using var thief = new TestDevice();
        var presented = (await app.LoginAsync(device: device)).RefreshSecret;
        var lost = await LoseAResponseAsync(app, presented);
        string? challenge = null, proof = null;
        switch (reason)
        {
            case "no-proof":
                // Os primeiros pedidos sem prova só pedem a prova: nenhum deles encerra a sessão nem deixa a linha do fim.
                for (var i = 0; i < RefreshPolicy.DefaultProofRequestLimit; i++)
                {
                    (await FromIphoneAsync(app, "refresh", presented)).StatusCode.Should().Be(HttpStatusCode.Conflict);
                }

                Ends(app).Should().BeEmpty();
                break;
            case "bad-signature":
                (challenge, var family) = await app.ChallengeAsync(presented);
                proof = thief.Sign(family, challenge);
                break;
            case "challenge-invalid":
                (challenge, family) = await app.ChallengeAsync(presented);
                proof = device.Sign(family, challenge);
                await app.ChallengeAsync(presented); // só o último desafio vale
                break;
            case "challenge-replayed":
                (challenge, family) = await app.ChallengeAsync(presented);
                proof = device.Sign(family, challenge);
                (await app.RefreshWithProofAsync(presented, challenge, proof)).StatusCode.Should().Be(HttpStatusCode.OK);
                break;
            case "successor-used":
                await LoseAResponseAsync(app, lost);
                break;
            case "chained":
                (await app.RecoverAsync(presented, device)).StatusCode.Should().Be(HttpStatusCode.OK);
                app.Time.Advance(TimeSpan.FromSeconds(30));
                presented = lost;
                break;
            case "window":
                app.Time.Advance(TimeSpan.FromDays(8));
                break;
        }

        using var refused = await FromIphoneAsync(app, "refresh", presented, challenge: challenge, proof: proof);

        refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        AssertSingleEnd(app, reason);

        using var again = await FromIphoneAsync(app, "refresh", presented, challenge: challenge, proof: proof);

        again.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        Ends(app).Should().HaveCount(2).And.ContainSingle(l => l.Contains("reason=reuse ", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ADisabledAccount_HasItsOwnReason()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        await using (var db = app.Db())
        {
            await db.Users.ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, app.Time.GetUtcNow()), Ct);
        }

        (await FromIphoneAsync(app, "refresh", login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        AssertSingleEnd(app, "account-unavailable");
    }

    [Theory]
    [InlineData("refresh", false)]
    [InlineData("refresh", true)]
    [InlineData("refresh/challenge", false)]
    [InlineData("refresh/challenge", true)]
    public async Task APausedGuest_IsLoggedOnceAsPaused_EvenAfterTheAccountIsResumed(string route, bool resumed)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var (_, invite) = await GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());
        var email = GuestSeed.NewEmail();
        using var accepted = await GuestSeed.AcceptAsync(app.Client, invite, email, GuestSeed.NewPassword());
        var guest = await GuestSeed.ReadLoginAsync(accepted);
        var owner = await app.LoginAsync();
        Guid guestId;
        await using (var db = app.Db())
        {
            guestId = (await db.Users.SingleAsync(u => u.Role == AccountRoles.Guest, Ct)).Id;
        }

        foreach (var action in resumed ? new[] { "pause", "resume" } : ["pause"])
        {
            using var done = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{guestId}/{action}", bearer: owner.AccessToken);
            done.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await FromIphoneAsync(app, route, guest.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        AssertSingleEnd(app, "guest-paused");
        Ends(app).Single().Should().NotContain(email).And.NotContain(guest.RefreshSecret);
    }

    [Theory]
    [InlineData("refresh")]
    [InlineData("refresh/challenge")]
    public async Task AWellFormedCookieOfNoSession_IsUnknown_AndItsValueStaysOutOfTheLog(string route)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var (secret, _) = SecretTokens.Generate();

        (await FromIphoneAsync(app, route, secret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        AssertSingleEnd(app, "unknown-token");
        app.Logs.Lines.Should().NotContain(l => l.Contains(secret, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(null, "no-cookie")]
    [InlineData("lixo", "unknown-token")]
    public async Task AChallengeWithoutAKnownCookie_IsToldApart(string? secret, string reason)
    {
        await using var app = await IdentityApp.StartAsync(postgres);

        (await FromIphoneAsync(app, "refresh/challenge", secret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        AssertSingleEnd(app, reason);
    }

    [Fact]
    public async Task ChallengesAndLateProofs_ThatKeepTheSession_AreNotEnds()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var secret = (await app.LoginAsync(device: device)).RefreshSecret;
        (await app.RefreshRawAsync(secret, clientHeader: false)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await FromIphoneAsync(app, "refresh/challenge", secret)).StatusCode.Should().Be(HttpStatusCode.OK, "nada a recuperar ainda");
        await LoseAResponseAsync(app, secret);
        var (challenge, family) = await app.ChallengeAsync(secret);
        app.Time.Advance(TimeSpan.FromMinutes(3));

        using var late = await FromIphoneAsync(app, "refresh", secret, challenge: challenge, proof: device.Sign(family, challenge));

        late.StatusCode.Should().Be(HttpStatusCode.Conflict);
        Ends(app).Should().BeEmpty();
    }

    [Fact]
    public async Task ARecoveryAndItsReplay_LeaveNoSecretOrEmailInAnyLogEntry()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        var lost = await LoseAResponseAsync(app, login.RefreshSecret);
        var (challenge, family) = await app.ChallengeAsync(login.RefreshSecret);
        var proof = device.Sign(family, challenge);

        // O texto do cliente é livre: o e-mail e o cookie vão também no User-Agent, que só pode virar a família do navegador.
        var userAgent = $"{IphoneApp} {app.OwnerEmail} uo_rt={login.RefreshSecret}";
        using var recovered = await FromIphoneAsync(app, "refresh", login.RefreshSecret, challenge: challenge, proof: proof, userAgent: userAgent);
        recovered.StatusCode.Should().Be(HttpStatusCode.OK);
        using var replay = await FromIphoneAsync(app, "refresh", login.RefreshSecret, challenge: challenge, proof: proof, userAgent: userAgent);
        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        AssertSingleEnd(app, "challenge-replayed");
        string[] forbidden =
        [
            app.OwnerEmail, login.AccessToken, login.RefreshSecret, lost, NewCookie(recovered), challenge, challenge.Split('.')[1], proof, device.PublicKey,
        ];
        string[] entries = [.. app.Logs.Lines, .. app.Logs.Scopes];
        foreach (var value in forbidden)
        {
            entries.Should().NotContain(l => l.Contains(value, StringComparison.OrdinalIgnoreCase));
        }
    }

    [Fact]
    public async Task TwoTabsRecoveringTheSameToken_HaveOneWinner_AndLogOnlyTheRefusal()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var secret = (await app.LoginAsync(device: device)).RefreshSecret;
        await LoseAResponseAsync(app, secret);
        var (first, family) = await app.ChallengeAsync(secret);
        var (second, _) = await app.ChallengeAsync(secret);
        await RotationHold.InstallAsync(app);

        // A aba com o último desafio gira o sucessor; a outra chega com o desafio dela enquanto a rotação está aberta.
        var winner = FromIphoneAsync(app, "refresh", secret, challenge: second, proof: device.Sign(family, second));
        await RotationHold.WaitUntilPausedAsync(app);
        var loser = FromIphoneAsync(app, "refresh", secret, challenge: first, proof: device.Sign(family, first));
        using var won = await winner;
        using var refused = await loser;

        won.StatusCode.Should().Be(HttpStatusCode.OK);
        refused.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        IdentityApp.Cookies(refused).Should().NotContain(c => c.Name == "uo_rt" && !c.IsDeletion, "só a vencedora recebe um cookie");
        AssertSingleEnd(app, "challenge-invalid");
        await using var db = app.Db();
        (await db.RefreshTokens.CountAsync(Ct)).Should().Be(3, "login, sucessor perdido e um único sucessor da recuperação");
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshRecovered, Ct)).Should().Be(1);
    }
}
