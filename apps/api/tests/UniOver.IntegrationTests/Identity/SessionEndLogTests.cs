using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using UniOver.BuildingBlocks.Persistence;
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

        if (proof is null)
        {
            // Os primeiros pedidos sem prova só pedem a prova: nenhum deles encerra a sessão nem deixa a linha do fim.
            for (var i = 0; i < RefreshPolicy.DefaultProofRequestLimit; i++)
            {
                (await FromIphoneAsync(app, "refresh", presented)).StatusCode.Should().Be(HttpStatusCode.Conflict);
            }

            Ends(app).Should().BeEmpty();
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

    private sealed record Counted(DateOnly Day, string Reason, string Browser, string Platform, string Installed, long Count);

    private const string EndsRoute = "/api/v1/identity/session-ends";

    private static DateOnly Today(IdentityApp app) => DateOnly.FromDateTime(app.Time.GetUtcNow().UtcDateTime);

    private static async Task<List<Counted>> CountsAsync(IdentityApp app)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "SELECT day, reason, browser, platform, installed, count FROM identity.session_ends ORDER BY day, reason", connection);
        await using var reader = await command.ExecuteReaderAsync(Ct);
        var rows = new List<Counted>();
        while (await reader.ReadAsync(Ct))
        {
            rows.Add(new Counted(
                reader.GetFieldValue<DateOnly>(0), reader.GetString(1), reader.GetString(2), reader.GetString(3), reader.GetString(4), reader.GetInt64(5)));
        }

        return rows;
    }

    /// <summary>
    /// The counting happens after the response, in order: once the visitor sent here is counted, everything before it was too. So an
    /// end counted twice, or not at all, shows in what this returns (without the visitor).
    /// </summary>
    private static async Task<List<Counted>> SettledCountsAsync(IdentityApp app)
    {
        static bool IsMarker(Counted row) => row is { Reason: "no-cookie", Browser: "other" };
        var markers = (await CountsAsync(app)).Where(IsMarker).Sum(row => row.Count);
        (await FromIphoneAsync(app, "refresh", null, userAgent: "marker")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        while (true)
        {
            var rows = await CountsAsync(app);
            if (rows.Where(IsMarker).Sum(row => row.Count) > markers)
            {
                return [.. rows.Where(row => !IsMarker(row))];
            }

            await Task.Delay(TimeSpan.FromMilliseconds(50), timeout.Token);
        }
    }

    private static async Task SeedCountsAsync(IdentityApp app, params Counted[] rows)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        foreach (var row in rows)
        {
            await using var command = new NpgsqlCommand(
                "INSERT INTO identity.session_ends (day, reason, browser, platform, installed, count) VALUES ($1, $2, $3, $4, $5, $6)", connection);
            foreach (var value in new object[] { row.Day, row.Reason, row.Browser, row.Platform, row.Installed, row.Count })
            {
                command.Parameters.Add(new NpgsqlParameter { Value = value });
            }

            await command.ExecuteNonQueryAsync(Ct);
        }
    }

    [Fact]
    public async Task EachEndedSession_IsCountedOnce_ByDayAndKindOfDevice()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var today = Today(app);
        for (var i = 0; i < 2; i++)
        {
            var login = await app.LoginAsync();
            (await FromIphoneAsync(app, "logout", login.RefreshSecret, login.AccessToken)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var rotated = await app.LoginAsync();
        (await app.RefreshRawAsync(rotated.RefreshSecret)).Dispose();
        app.Time.Advance(TimeSpan.FromSeconds(30));
        (await FromIphoneAsync(app, "refresh", rotated.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        (await SettledCountsAsync(app)).Should().BeEquivalentTo(
        [
            new Counted(today, "logout", "safari", "iphone", "yes", 2),
            new Counted(today, "no-key", "safari", "iphone", "yes", 1),
        ]);

        app.Time.Advance(TimeSpan.FromDays(1));
        (await FromIphoneAsync(app, "refresh", "lixo")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        (await SettledCountsAsync(app)).Should().HaveCount(3).And.ContainEquivalentOf(
            new Counted(today.AddDays(1), "unknown-token", "safari", "iphone", "yes", 1));
    }

    [Fact]
    public async Task TheCounts_HaveNoColumnForAPerson_AndKeepNothingTheClientWrote()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var userAgent = $"{IphoneApp} {app.OwnerEmail} uo_rt={login.RefreshSecret}";
        (await FromIphoneAsync(app, "logout", login.RefreshSecret, login.AccessToken, userAgent: userAgent)).StatusCode.Should().Be(HttpStatusCode.NoContent);

        (await SettledCountsAsync(app)).Should().Equal(new Counted(Today(app), "logout", "safari", "iphone", "yes", 1));

        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns "
            + "WHERE table_schema = 'identity' AND table_name = 'session_ends'", connection);
        (await command.ExecuteScalarAsync(Ct)).Should().Be("day,reason,browser,platform,installed,count");
    }

    [Fact]
    public async Task WhenTheCountCannotBeStored_SigningOutAndRefreshingAnswerAsAlways()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        await using (var db = app.Db())
        {
            await db.Database.ExecuteSqlRawAsync("DROP TABLE identity.session_ends", Ct);
        }

        (await FromIphoneAsync(app, "logout", login.RefreshSecret, login.AccessToken)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await FromIphoneAsync(app, "refresh", null)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var again = await app.LoginAsync();
        (await FromIphoneAsync(app, "refresh", again.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.OK);

        Ends(app).Should().HaveCount(2, "the log line does not depend on the count");
    }

    [Fact]
    public async Task OnlyTheOwnerReadsTheRanking_AnonymousIs401_AndAGuestIs403()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var owner = await app.LoginAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        (await app.SendAsync(HttpMethod.Get, EndsRoute)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await app.SendAsync(HttpMethod.Get, EndsRoute, bearer: guest.Login.AccessToken)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await app.SendAsync(HttpMethod.Get, EndsRoute, bearer: owner.AccessToken)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task TheRanking_CoversSevenAndThirtyDays_WithVisitorsSignOutsAndRepeatsApart()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var owner = await app.LoginAsync();
        var today = Today(app);
        await SeedCountsAsync(
            app,
            new Counted(today, "no-proof", "safari", "iphone", "yes", 3),
            new Counted(today.AddDays(-6), "no-proof", "chrome", "android", "no", 1),
            new Counted(today, "expired", "chrome", "pc", "no", 2),
            new Counted(today.AddDays(-7), "expired", "chrome", "pc", "no", 10),
            new Counted(today.AddDays(-29), "window", "safari", "ipad", "yes", 1),
            new Counted(today.AddDays(-30), "window", "safari", "ipad", "yes", 99),
            new Counted(today, "no-cookie", "chrome", "pc", "no", 50),
            new Counted(today, "logout", "edge", "pc", "no", 4),
            new Counted(today, "reuse", "safari", "iphone", "yes", 5));

        using var response = await app.SendAsync(HttpMethod.Get, EndsRoute, bearer: owner.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await IdentityApp.JsonAsync(response);
        body.GetProperty("retentionDays").GetInt32().Should().Be(90);
        var windows = body.GetProperty("windows").EnumerateArray().ToList();
        windows.Select(w => w.GetProperty("days").GetInt32()).Should().Equal(7, 30);
        static IEnumerable<(string?, long)> Ranking(System.Text.Json.JsonElement window) =>
            window.GetProperty("reasons").EnumerateArray().Select(r => (r.GetProperty("reason").GetString(), r.GetProperty("count").GetInt64()));
        Ranking(windows[0]).Should().Equal(("no-proof", 4), ("expired", 2));
        Ranking(windows[1]).Should().Equal(("expired", 12), ("no-proof", 4), ("window", 1));
        windows.Select(w => w.GetProperty("total").GetInt64()).Should().Equal(6, 17);
        foreach (var window in windows)
        {
            window.GetProperty("noCookie").GetInt64().Should().Be(50);
            window.GetProperty("signOuts").GetInt64().Should().Be(4);
            window.GetProperty("repeated").GetInt64().Should().Be(5);
        }

        var top = windows[0].GetProperty("reasons")[0].GetProperty("top");
        top.GetProperty("browser").GetString().Should().Be("safari");
        top.GetProperty("platform").GetString().Should().Be("iphone");
        top.GetProperty("installed").GetString().Should().Be("yes");
        top.GetProperty("count").GetInt64().Should().Be(3);
    }

    [Theory]
    [InlineData(null, 90)]
    [InlineData("40", 40)]
    public async Task TheDailyCleaning_RemovesTheCountsPastTheRetention_AndKeepsTheRest(string? setting, int days)
    {
        await using var app = await IdentityApp.StartAsync(postgres, new IdentityAppOptions
        {
            Extra = setting is null ? null : new Dictionary<string, string?> { ["Modules:Identity:SessionEnds:RetentionDays"] = setting },
        });
        var today = Today(app);
        await SeedCountsAsync(
            app,
            new Counted(today.AddDays(-days - 1), "expired", "safari", "iphone", "yes", 1),
            new Counted(today.AddDays(-days), "expired", "safari", "iphone", "yes", 2),
            new Counted(today, "expired", "safari", "iphone", "yes", 3));

        var results = await app.Services.GetRequiredService<AuditPurgeService>().RunOnceAsync(Ct);

        var job = results.Should().ContainSingle(r => r.Name == "identity.session_ends").Which;
        job.Succeeded.Should().BeTrue();
        job.Removed.Should().Be(1);
        (await CountsAsync(app)).Select(r => r.Count).Should().Equal(2, 3);
    }
}
