using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Persistence;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Security;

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
        (response.Headers.CacheControl?.NoStore).Should().BeTrue("o segredo da resposta não pode ficar em cache");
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

    /// <summary>
    /// A retirada perde a corrida para o primeiro uso do token novo: entre a leitura do agente (só o pendente) e a gravação
    /// da retirada, outra conexão promove o pendente a token em uso. A retirada tem de apagar as duas colunas mesmo assim.
    /// Teste direto no handler, com um interceptador que provoca a corrida de verdade.
    /// </summary>
    [Fact]
    public async Task RemovingThePresenceToken_WhileItsFirstUsePromotesIt_LeavesNoTokenValid()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var pending = await IssueAsync(app);
        var racer = new PromotedDuringSave(app.App, app.Agent.Id, DeviceSecrets.HashToken(pending));
        var builder = new DbContextOptionsBuilder<DevicesDbContext>();
        ModuleDatabase.Configure(builder, app.App.Database.OwnerConnection, DevicesDbContext.SchemaName, typeof(DevicesDbContext).Assembly);
        builder.AddInterceptors(racer);
        await using var db = new DevicesDbContext(builder.Options);
        var handler = new PresenceTokenHandler(
            db,
            app.App.Services.GetRequiredService<IDeviceTokenCache>(),
            new PairingAuditWriter(db, app.App.Time),
            app.App.Services.GetRequiredService<PresenceServiceStates>(),
            app.App.Time);

        (await handler.RevokeAsync(app.Agent.Id, app.Agent.Slug, new ClientInfo(null, null), Ct)).Should().BeTrue();

        racer.Fired.Should().BeTrue("a promoção aconteceu entre a leitura e a gravação da retirada");
        await using var check = app.App.Db();
        var row = await check.Agents.AsNoTracking().SingleAsync(a => a.Id == app.Agent.Id, Ct);
        row.PresenceTokenHash.Should().BeNull("o token promovido no meio da retirada também sai");
        row.PresencePendingHash.Should().BeNull();
        (await HandshakeAsync(app, "presence", pending)).Should().Be(HttpStatusCode.Unauthorized);
    }

    /// <summary>
    /// Uma abertura que leu o token antes da retirada termina depois dela: a próxima abertura com o mesmo token tem de ser
    /// recusada, sem uma resposta guardada da leitura anterior valendo até o cache vencer.
    /// </summary>
    [Fact]
    public async Task AValidationThatRacesTheRemoval_DoesNotKeepTheRemovedTokenValid()
    {
        var racer = new RemovedAfterTheRead();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = racer, TokenCacheSeconds = 30 });
        var presence = await IssueAsync(app);
        await using (var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence))
        {
            await service.SendTextAsync(State(service));
        }

        var cache = app.App.Services.GetRequiredService<IDeviceTokenCache>();
        cache.Invalidate(app.Agent.Id);
        racer.OnRead = async () =>
        {
            // O que a retirada faz, na mesma ordem: grava e só então tira o agente do cache.
            await using var other = app.App.Db();
            await other.Agents.Where(a => a.Id == app.Agent.Id).ExecuteUpdateAsync(
                u => u.SetProperty(a => a.PresenceTokenHash, (byte[]?)null).SetProperty(a => a.PresencePendingHash, (byte[]?)null));
            cache.Invalidate(app.Agent.Id);
        };

        _ = await HandshakeAsync(app, "presence", presence);

        racer.Fired.Should().BeTrue("a retirada aconteceu entre a leitura do token e a resposta");
        (await HandshakeAsync(app, "presence", presence)).Should().Be(HttpStatusCode.Unauthorized, "o token retirado não vale mais");
    }

    /// <summary>
    /// A retirada termina entre a validação do token e o registro da conexão: na hora de fechar não havia conexão
    /// registrada, e a que entra depois não pode ficar no ar com o token retirado.
    /// </summary>
    [Fact]
    public async Task ARemovalBetweenTheValidationAndTheAttach_ClosesTheAdmittedConnection()
    {
        var racer = new RemovedAfterTheRead();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = racer });
        var presence = await IssueAsync(app);
        await using (var first = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence))
        {
            await first.SendTextAsync(State(first));
        }

        var states = app.App.Services.GetRequiredService<PresenceServiceStates>();
        await TransportApp.WaitUntilAsync(() => !states.TryGetSession(app.Agent.Slug, out _), "a primeira conexão saiu");
        racer.OnRead = async () =>
        {
            // A retirada de verdade, pela rota, com o token de dispositivo: ainda não há conexão de presença registrada.
            using var removed = await app.App.SendAsync(HttpMethod.Delete, TokenRoute(app.Agent.Slug), bearer: app.Agent.Token);
            removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        };

        await using var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence);

        racer.Fired.Should().BeTrue("a retirada aconteceu depois da leitura do token e antes do registro da conexão");
        (await service.WaitForCloseAsync()).Status.Should().Be((WebSocketCloseStatus)4403);
        (await AgentRowAsync(app)).GetProperty("presence").ValueKind.Should().Be(JsonValueKind.Null);
    }

    /// <summary>
    /// A abertura recusada solta a pendência no fim do pedido, e a registrada solta no registro, com a conexão ainda no
    /// ar: nenhuma das duas deixa guardada uma revogação posterior.
    /// </summary>
    [Fact]
    public async Task NeitherARefusedNorALiveConnection_KeepsLaterRevocations()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var presence = await IssueAsync(app);
        var states = app.App.Services.GetRequiredService<PresenceServiceStates>();

        (await HandshakeAsync(app, "presence", "uo_prs_" + new string('A', 43))).Should().Be(HttpStatusCode.Unauthorized);
        await using var service = await FakeAgent.ConnectPresenceAsync(app.Server, app.Agent.Slug, presence);
        await TransportApp.WaitUntilAsync(() => states.TryGetSession(app.Agent.Slug, out _), "a conexão foi registrada");

        await TransportApp.WaitUntilAsync(
            () =>
            {
                states.CloseAsync("outro-pc", AgentCloseReason.Revoked, Ct).GetAwaiter().GetResult();
                return states.TrackedRevocations == 0;
            },
            "nenhuma abertura ficou pendente");
    }

    /// <summary>Na primeira gravação, promove por outra conexão o pendente a token em uso (o primeiro uso do token novo).</summary>
    private sealed class PromotedDuringSave(DevicesApp app, Guid agentId, byte[] hash) : SaveChangesInterceptor
    {
        public bool Fired { get; private set; }

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (!Fired)
            {
                Fired = true;
                await using var other = app.Db();
                await other.Agents
                    .Where(a => a.Id == agentId && a.PresencePendingHash == hash)
                    .ExecuteUpdateAsync(
                        u => u.SetProperty(a => a.PresenceTokenHash, hash).SetProperty(a => a.PresencePendingHash, (byte[]?)null),
                        cancellationToken);
            }

            return result;
        }
    }

    /// <summary>Quando armado, logo depois da leitura do agente pelo token de presença roda a retirada por outra conexão.</summary>
    private sealed class RemovedAfterTheRead : DbCommandInterceptor
    {
        public Func<Task>? OnRead { get; set; }

        public bool Fired { get; private set; }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (OnRead is { } inject
                && command.CommandText.Contains("presence_token_hash", StringComparison.OrdinalIgnoreCase)
                && command.CommandText.Contains("presence_pending_hash", StringComparison.OrdinalIgnoreCase)
                && command.CommandText.TrimStart().StartsWith("SELECT", StringComparison.OrdinalIgnoreCase))
            {
                OnRead = null;
                Fired = true;
                await inject();
            }

            return await base.ReaderExecutedAsync(command, eventData, result, cancellationToken);
        }
    }
}
