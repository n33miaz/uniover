using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity;

/// <summary>Cada sessão que acaba deixa uma linha de log com o motivo e o tipo de aparelho, sem dado pessoal nem segredo.</summary>
[Collection(PostgresGroup.Name)]
public sealed class SessionEndLogTests(PostgresFixture postgres)
{
    private const string IphoneApp = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

    private static Task<HttpResponseMessage> FromIphoneAsync(IdentityApp app, string route, string? secret, string? bearer = null) =>
        app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/auth/" + route, bearer: bearer, cookie: secret is null ? null : "uo_rt=" + secret,
            userAgent: IphoneApp, extraHeaders: new Dictionary<string, string> { ["X-UniOver-Client-Env"] = "iphone;standalone" });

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
}
