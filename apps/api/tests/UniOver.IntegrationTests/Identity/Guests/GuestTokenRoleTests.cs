using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Identity.Guests;

[Collection(PostgresGroup.Name)]
public sealed class GuestTokenRoleTests(PostgresFixture postgres)
{
    [Fact]
    public async Task Guest_WithAForgedRole_IsRefusedEverywhere_EvenOnTheTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var key = app.SigningKey;
        var now = app.Time.GetUtcNow();
        string Token(string role) => IdentityApp.CraftToken(key, now.AddMinutes(-1), now.AddHours(1), role: role);

        foreach (var role in new[] { "admin", "Owner", "GUEST", string.Empty })
        {
            using var tv = await app.GetAsync("/api/v1/tv/state", bearer: Token(role));
            using var devices = await app.GetAsync("/api/v1/devices/agents", bearer: Token(role));
            tv.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"papel '{role}' na TV");
            devices.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"papel '{role}' em Aparelhos");
        }
    }

    [Fact]
    public async Task TokenWithoutTheRoleClaim_IsDeniedEverywhere_ItIsNoLongerTheOwner()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var now = app.Time.GetUtcNow();
        var roleless = IdentityApp.CraftToken(app.SigningKey, now.AddMinutes(-1), now.AddHours(1), role: null);

        // O token está assinado e dentro da validade: a autenticação passa, mas nenhuma política aceita quem não tem papel.
        foreach (var (method, url) in new[]
        {
            (HttpMethod.Get, "/api/v1/devices/agents"),
            (HttpMethod.Get, "/api/v1/tv/state"),
            (HttpMethod.Get, "/api/v1/identity/me"),
            (HttpMethod.Patch, "/api/v1/identity/me"),
            (HttpMethod.Get, "/api/v1/identity/guests"),
            (HttpMethod.Get, "/api/v1/training/exercises"),
            (HttpMethod.Post, "/api/v1/identity/auth/stream-ticket"),
        })
        {
            using var response = await app.SendAsync(method, url, method == HttpMethod.Patch ? new { displayName = "Nome" } : null, bearer: roleless);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {url} com token sem papel");
        }
    }

    [Fact]
    public async Task TokenWithAnOwnerRole_FromAnotherAccount_StillReachesTheOwnerRoutes()
    {
        // O papel explícito de dono (o que o servidor sempre emite) continua valendo: só o "sem papel" deixou de valer.
        await using var app = await TvApp.StartAsync(postgres);

        using var devices = await app.GetAsync("/api/v1/devices/agents", bearer: app.OtherUserToken());
        var otherId = Guid.NewGuid();
        await app.ShareDefaultTvAsync(otherId);
        using var tv = await app.GetAsync("/api/v1/tv/state", bearer: app.OtherUserToken(otherId));

        devices.StatusCode.Should().Be(HttpStatusCode.OK);
        tv.StatusCode.Should().Be(HttpStatusCode.OK);
    }
}
