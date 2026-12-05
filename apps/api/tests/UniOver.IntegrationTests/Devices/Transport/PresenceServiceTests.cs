using System.Net;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.Transport;

/// <summary>
/// O serviço de presença (ADR 0025) de ponta a ponta: o token de presença tem escopo próprio (abre só a rota de presença e
/// nunca o canal do agente), a rota aceita só o relato de estado, o token novo só vale de vez no primeiro uso, e revogar
/// fecha a conexão viva. A lista de aparelhos mostra "ligado, sem sessão" com o agente fora do ar.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PresenceServiceTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string TokenRoute(string slug) => $"/api/v1/devices/agents/{slug}/presence-token";

    private static async Task<string> IssueAsync(TransportApp app, string? bearer = null)
    {
        using var response = await app.App.SendAsync(HttpMethod.Post, TokenRoute(app.Agent.Slug), bearer: bearer ?? app.Agent.Token);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue("o segredo da resposta não pode ficar em cache");
        return (await JsonSerializer.DeserializeAsync<JsonElement>(await response.Content.ReadAsStreamAsync(Ct), cancellationToken: Ct))
            .GetProperty("token").GetString()!;
    }

    private static async Task<HttpStatusCode> HandshakeAsync(TransportApp app, string route, string? bearer)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/devices/agents/{app.Agent.Slug}/{route}");
        if (bearer is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        using var response = await app.App.Client.SendAsync(request, Ct);
        return response.StatusCode;
    }

    private static string State(FakeAgent service, string session = "none", string agent = "stopped", long uptime = 7200) =>
        service.Envelope(
            "presence.state.v1",
            new JsonObject
            {
                ["uptimeSeconds"] = uptime,
                ["session"] = session,
                ["agent"] = agent,
                ["serviceVersion"] = "0.79.1+3f2a9c1d",
            });

    private static async Task<JsonElement> AgentRowAsync(TransportApp app)
    {
        using var response = await app.App.ListAgentsRawAsync(app.Login);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var list = await JsonSerializer.DeserializeAsync<JsonElement>(await response.Content.ReadAsStreamAsync(Ct), cancellationToken: Ct);
        return list.EnumerateArray().Single(a => a.GetProperty("slug").GetString() == app.Agent.Slug);
    }

    [Fact]
    public async Task OnlyTheDeviceToken_GetsAPresenceToken_AndThePresenceTokenOnlyOpensThePresenceRoute()
    {
        await using var app = await TransportApp.StartAsync(postgres);

        // O JWT do dono e um token desconhecido não emitem token de presença.
        using (var byOwner = await app.App.SendAsync(HttpMethod.Post, TokenRoute(app.Agent.Slug), bearer: app.Login.AccessToken))
        {
            byOwner.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        var presence = await IssueAsync(app);
        presence.Should().StartWith(DeviceSecrets.PresenceTokenPrefix);

        // O token de presença não emite outro token, não abre o canal do agente, e o de dispositivo não abre a rota de presença.
        using (var byPresence = await app.App.SendAsync(HttpMethod.Post, TokenRoute(app.Agent.Slug), bearer: presence))
        {
            byPresence.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        (await HandshakeAsync(app, "ws", presence)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "ws/handover", presence)).Should().Be(HttpStatusCode.Unauthorized);
        var guest = await app.App.NewGuestAsync();
        (await HandshakeAsync(app, "presence", null)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "presence", guest.Login.AccessToken)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "presence", app.Agent.Token)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "presence", app.Login.AccessToken)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "presence", DeviceSecrets.NewPresenceToken().Token)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "presence", presence)).Should().Be(HttpStatusCode.BadRequest, "válido, mas sem upgrade");

        // O token de presença de um agente não abre a rota de outro.
        var other = await app.PairAnotherAsync("Outro PC");
        using var otherRequest = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/devices/agents/{other.Slug}/presence");
        otherRequest.Headers.Authorization = new AuthenticationHeaderValue("Bearer", presence);
        using var otherResponse = await app.App.Client.SendAsync(otherRequest, Ct);
        otherResponse.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        // Nem o token de dispositivo de um agente pede ou tira o token de presença de outro.
        using (var issueForOther = await app.App.SendAsync(HttpMethod.Post, TokenRoute(other.Slug), bearer: app.Agent.Token))
        {
            issueForOther.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using (var revokeForOther = await app.App.SendAsync(HttpMethod.Delete, TokenRoute(other.Slug), bearer: app.Agent.Token))
        {
            revokeForOther.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        var logs = string.Join('\n', app.App.Logs.Lines);
        logs.Should().NotContain(presence[DeviceSecrets.PresenceTokenPrefix.Length..]);
    }

    [Fact]
    public async Task TheState_ShowsInTheList_AsOnWithoutSession_WhileTheAgentIsOff_AndGoesAwayWithTheConnection()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var presence = await IssueAsync(app);

        (await AgentRowAsync(app)).GetProperty("presence").ValueKind.Should().Be(JsonValueKind.Null);

        await using (var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence))
        {
            await service.SendTextAsync(State(service, session: "none", agent: "stopped", uptime: 7200));
            await TransportApp.WaitUntilAsync(
                async () => (await AgentRowAsync(app)).GetProperty("presence").ValueKind == JsonValueKind.Object, "relato na lista");

            var row = await AgentRowAsync(app);
            row.GetProperty("connected").GetBoolean().Should().BeFalse("o agente não está conectado; só o serviço");
            row.GetProperty("presence").GetProperty("session").GetString().Should().Be("none");
            row.GetProperty("presence").GetProperty("agent").GetString().Should().Be("stopped");
            row.GetProperty("presence").GetProperty("serviceVersion").GetString().Should().Be("0.79.1+3f2a9c1d");
            row.GetProperty("bootedAt").GetDateTimeOffset().Should().BeCloseTo(DateTimeOffset.UtcNow.AddHours(-2), TimeSpan.FromMinutes(5));
            app.Presence.Get(app.Agent.Slug)?.Connected.Should().NotBe(true, "a conexão de presença não conta como o agente conectado");
        }

        await TransportApp.WaitUntilAsync(
            async () => (await AgentRowAsync(app)).GetProperty("presence").ValueKind == JsonValueKind.Null, "relato some com a conexão");
    }

    [Fact]
    public async Task ThePresenceConnection_NeverReplacesTheAgentConnection()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var presence = await IssueAsync(app);
        await using var agent = await app.ConnectAsync();
        await agent.SendHelloAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello");

        await using var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence);
        await service.SendTextAsync(State(service, session: "open", agent: "running"));
        await TransportApp.WaitUntilAsync(
            async () => (await AgentRowAsync(app)).GetProperty("presence").ValueKind == JsonValueKind.Object, "relato");

        agent.State.Should().Be(WebSocketState.Open);
        app.Presence.Get(app.Agent.Slug)!.Connected.Should().BeTrue();
    }

    [Fact]
    public async Task AnythingButTheState_ClosesThePresenceConnection_WithPolicyViolation()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var presence = await IssueAsync(app);
        await using var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence);

        await service.SendHelloAsync();

        (await service.WaitForCloseAsync()).Status.Should().Be(WebSocketCloseStatus.PolicyViolation);
    }

    [Fact]
    public async Task ANewToken_StaysPending_TheOldOneKeepsWorking_UntilTheNewOneIsUsed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await IssueAsync(app);
        await using (var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, first))
        {
            await service.SendTextAsync(State(service));
        }

        // Uma reinstalação pede outro token; se a elevação for recusada, o serviço instalado continua com o primeiro.
        var second = await IssueAsync(app);
        (await HandshakeAsync(app, "presence", first)).Should().Be(HttpStatusCode.BadRequest, "o token em uso segue valendo");

        await using (var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, second))
        {
            await service.SendTextAsync(State(service));
        }

        (await HandshakeAsync(app, "presence", first)).Should().Be(HttpStatusCode.Unauthorized, "o novo, usado, tirou o antigo");
        (await HandshakeAsync(app, "presence", second)).Should().Be(HttpStatusCode.BadRequest);

        await using var db = app.App.Db();
        var row = await db.Agents.AsNoTracking().SingleAsync(a => a.Id == app.Agent.Id, Ct);
        row.PresencePendingHash.Should().BeNull();
        row.PresenceTokenHash.Should().Equal(DeviceSecrets.HashToken(second));
    }

    [Fact]
    public async Task RemovingThePresenceToken_ClosesTheLiveConnection_AndTheTokenStopsWorking()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var presence = await IssueAsync(app);
        await using var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence);
        await service.SendTextAsync(State(service));

        using (var removed = await app.App.SendAsync(HttpMethod.Delete, TokenRoute(app.Agent.Slug), bearer: app.Agent.Token))
        {
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await service.WaitForCloseAsync()).Status.Should().Be((WebSocketCloseStatus)4403);
        (await HandshakeAsync(app, "presence", presence)).Should().Be(HttpStatusCode.Unauthorized);

        await using var db = app.App.Db();
        (await db.PairingAudit.AsNoTracking().Where(a => a.AgentId == app.Agent.Id).Select(a => a.Event).ToListAsync(Ct))
            .Should().Contain([PairingEvents.PresenceTokenIssued, PairingEvents.PresenceTokenRevoked]);
    }

    [Fact]
    public async Task RevokingTheAgent_ClosesThePresenceConnection_AndRefusesThePresenceToken()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var presence = await IssueAsync(app);
        await using var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence);
        await service.SendTextAsync(State(service));

        using (var revoke = await app.App.RevokeRawAsync(app.Login, app.Agent.Id, "teste"))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await service.WaitForCloseAsync()).Status.Should().Be((WebSocketCloseStatus)4403);
        (await HandshakeAsync(app, "presence", presence)).Should().Be(HttpStatusCode.Forbidden);
        (await AgentRowAsync(app)).GetProperty("presence").ValueKind.Should().Be(JsonValueKind.Null);
    }
}
