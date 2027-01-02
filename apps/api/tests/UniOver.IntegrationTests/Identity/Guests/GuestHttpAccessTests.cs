using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Guests;

[Collection(PostgresGroup.Name)]
public sealed class GuestHttpAccessTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Guest_GetsA403OnDevicesTrainingAndOwnerOnlyAccountRoutes_And200OnTheTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        await app.ShareDefaultTvAsync(guest.UserId);
        var token = guest.Login.AccessToken;

        var forbidden = new (HttpMethod Method, string Url, object? Body)[]
        {
            // O convidado de hoje não tem tv:edit-shortcuts: renomear, ocultar e reordenar atalhos seguem recusados.
            (HttpMethod.Patch, $"/api/v1/tv/shortcuts/{Guid.NewGuid()}", new { customLabel = "Meu app" }),
            (HttpMethod.Put, "/api/v1/tv/shortcuts/order", new { ids = new[] { Guid.NewGuid() } }),
            (HttpMethod.Get, "/api/v1/devices/agents", null),
            // A leitura da telemetria é só do dono (o convidado só a grava).
            (HttpMethod.Get, "/api/v1/devices/client-events", null),
            (HttpMethod.Get, "/api/v1/tv/config", null),
            (HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = "pc-casa" }),
            (HttpMethod.Post, $"/api/v1/devices/agents/{Guid.NewGuid()}/revoke", null),
            (HttpMethod.Post, $"/api/v1/devices/agents/{Guid.NewGuid()}/logs", new { lines = 10 }),
            (HttpMethod.Post, $"/api/v1/devices/agents/{Guid.NewGuid()}/maintenance", new { action = "restart" }),
            (HttpMethod.Post, $"/api/v1/devices/agents/{Guid.NewGuid()}/wake", new { helperId = Guid.NewGuid() }),
            (HttpMethod.Post, "/api/v1/devices/pairing/approve", new { userCode = "ABCD-EFGH" }),
            (HttpMethod.Get, "/api/v1/pc/status", null),
            (HttpMethod.Post, "/api/v1/pc/power", new { action = "LOCK" }),
            (HttpMethod.Get, "/api/v1/training/exercises", null),
            (HttpMethod.Get, "/api/v1/training/routines", null),
            (HttpMethod.Get, "/api/v1/training/sessions", null),
            (HttpMethod.Get, "/api/v1/training/goals", null),
            (HttpMethod.Get, "/api/v1/training/catalog/credits", null),
            (HttpMethod.Post, "/api/v1/training/catalog/imports/wger", null),
            (HttpMethod.Post, "/api/v1/identity/guest-invites", new { displayName = "Outro" }),
            (HttpMethod.Get, "/api/v1/identity/guest-invites", null),
            (HttpMethod.Get, "/api/v1/identity/guests", null),
            (HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/revoke", null),
            (HttpMethod.Post, $"/api/v1/identity/guest-invites/{Guid.NewGuid()}/revoke", null),
            (HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = new[] { "module:tv", "module:training" } }),
        };
        foreach (var (method, url, body) in forbidden)
        {
            using var response = await app.SendAsync(method, url, body, bearer: token);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {url}");
        }

        // E o Treino inteiro (as rotas de dado e a importação do catálogo): o convidado de hoje só tem a TV (e nem o PC).
        foreach (var (method, pattern, url, body) in TrainingPermissionMap.AllCalls())
        {
            using var response = await app.SendAsync(new HttpMethod(method), url, body, bearer: token);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {pattern} para quem só tem a TV");
        }

        // E o convidado não se revogou nem se promoveu por tentativa.
        await using var db = app.Identity();
        (await db.Users.SingleAsync(u => u.Id == guest.UserId, Ct)).DisabledAt.Should().BeNull();
        (await db.UserGrants.Where(g => g.UserId == guest.UserId).Select(g => g.Permission).ToListAsync(Ct))
            .Should().BeEquivalentTo(PermissionRules.TvControlOnly, "o convidado não ampliou as próprias permissões");

        foreach (var url in new[] { "/api/v1/tv/state", "/api/v1/tv/shortcuts", "/api/v1/identity/me" })
        {
            using var response = await app.GetAsync(url, bearer: token);
            response.StatusCode.Should().Be(HttpStatusCode.OK, url);
        }
    }

    [Fact]
    public async Task Guest_WithThePcModule_ReachesThePcRoutesOverHttp_AndOnlyHisOwnPcCounts()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow(), "Raphael", ["module:pc"]);
        var token = guest.Login.AccessToken;

        using var status = await app.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: token);
        using var media = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/media", new { action = "PLAY_PAUSE" }, bearer: token);
        using var withoutModule = await app.SendAsync(
            HttpMethod.Get, "/api/v1/pc/status",
            bearer: (await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow(), "Sem PC")).Login.AccessToken);

        // Com a permissão a rota abre (200 e 409 "sem PC seu" não são 403); sem ela, a mesma rota é recusada.
        status.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(status)).GetProperty("available").GetBoolean().Should().BeFalse("ele ainda não pareou um PC");
        media.StatusCode.Should().Be(HttpStatusCode.Conflict);
        withoutModule.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task Owner_StillReachesEverythingTheGuestCannot()
    {
        await using var app = await TvApp.StartAsync(postgres);

        foreach (var url in new[]
        {
            "/api/v1/devices/agents", "/api/v1/identity/passkeys", "/api/v1/identity/guests", "/api/v1/identity/guest-invites",
            "/api/v1/tv/state", "/api/v1/tv/config", "/api/v1/identity/me",
        })
        {
            using var response = await app.GetAsync(url);
            response.StatusCode.Should().Be(HttpStatusCode.OK, url);
        }
    }
}
