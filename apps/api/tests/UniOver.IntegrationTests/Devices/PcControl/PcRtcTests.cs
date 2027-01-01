using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// O canal direto (WebRTC) do controle do PC: a API só faz a sinalização autenticada. Cobre o repasse da oferta ao agente pelo
/// canal que já existe (resposta e token de volta), que só o dono do PC abre o canal, a vida curta do token, o fechamento por
/// quem pediu ou pelo agente e a trilha, sem SDP nem token em lugar nenhum.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class PcRtcTests(PostgresFixture postgres)
{
    private const string Control = "pc.control.v1";
    private const string Rtc = "pc.rtc.v1";
    private const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    private static readonly string[] ScreenScopes = ["screen"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    private static Task<FakeAgent> ConnectDirectAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc);

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, string path, object? body, string? token = null) =>
        app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{path}", body, token ?? app.Login.AccessToken);

    /// <summary>O agente simulado atende a oferta como o de verdade: a resposta SDP primeiro, depois o resultado do comando.</summary>
    private static async Task<JsonElement> AnswerOfferAsync(FakeAgent agent, string answerSdp = "ANSWER-SDP", bool ok = true)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var body = command.GetProperty("body");
        if (ok)
        {
            await agent.SendTextAsync(agent.Envelope(
                "pc.rtc.answer.v1",
                new JsonObject { ["sessionId"] = body.GetProperty("sessionId").GetGuid(), ["sdp"] = answerSdp },
                command.GetProperty("id").GetGuid()));
        }

        var result = ok
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "rtc_unavailable", ["message"] = "texto livre" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
        return command;
    }

    private static async Task<(JsonElement Answer, JsonElement Offer)> OpenAsync(
        TransportApp app, FakeAgent agent, bool replacing = false)
    {
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        var offer = await AnswerOfferAsync(agent);
        if (replacing)
        {
            // Um canal já aberto: a API só fecha o anterior (avisando o agente) DEPOIS de o agente aceitar a oferta nova.
            (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        }

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response), offer);
    }

    private static async Task<Guid> CurrentPcAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("agentId").GetGuid();
    }

    // ---- a liberação da tela: permissão, dono, aparelho, canal pai e a trilha de começo e fim ----

    /// <summary>
    /// Respostas forçadas por permissão sobre a porta de verdade. O dono tem o catálogo inteiro e não há rota que lhe tire uma
    /// permissão: sem isto a conferência de <c>pc:screen</c> nunca decidiria nada num teste.
    /// </summary>
    private sealed class GrantGate
    {
        public ConcurrentDictionary<string, bool> Forced { get; } = new(StringComparer.Ordinal);
    }

    private sealed class GatedGrants(IAccessGrants inner, GrantGate gate) : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) =>
            gate.Forced.TryGetValue(permission, out var forced) ? Task.FromResult(forced) : inner.HasAsync(userId, permission, cancellationToken);

        // A permissão retirada também sai da lista: só o limite de uso a deixa na lista e recusa a conferência (ADR 0051).
        public async Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            [.. (await inner.GetAsync(userId, cancellationToken)).Where(p => !gate.Forced.TryGetValue(p, out var forced) || forced)];
    }

    private Task<TransportApp> StartScreenAppAsync(GrantGate? gate = null) =>
        TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            PcScreen = true,
            ConfigureServices = gate is null
                ? null
                : services => services.AddSingleton<IAccessGrants>(
                    provider => new GatedGrants(provider.GetRequiredService<AccessGrantsService>(), gate)),
        });

    /// <summary>A entrega ao agente de verdade, menos a das mensagens que o teste perde no caminho.</summary>
    private sealed class LossyGateway(IAgentGateway inner, Func<OutboundMessage, bool> lost) : IAgentGateway
    {
        public Task<Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default) =>
            lost(message) ? Task.FromResult(Result.Failure(AgentErrors.Offline)) : inner.SendAsync(agentId, message, cancellationToken);

        public Task<Result<AgentReply>> RequestAsync(
            string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default) =>
            lost(message)
                ? Task.FromResult(Result.Failure<AgentReply>(AgentErrors.Timeout))
                : inner.RequestAsync(agentId, message, timeout, cancellationToken);
    }

    private Task<TransportApp> StartLossyScreenAppAsync(Func<OutboundMessage, bool> lost) =>
        TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            PcScreen = true,
            ConfigureServices = services => services.AddSingleton<IAgentGateway>(
                provider => new LossyGateway(provider.GetRequiredService<AgentGateway>(), lost)),
        });

    private static Task<FakeAgent> ConnectScreenAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");

    private static object ScreenRequest(Guid parentId) => new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId };

    /// <summary>Abre a tela sobre o canal pai; com <paramref name="replacing"/>, consome o aviso <c>replaced</c> da visualização anterior.</summary>
    private static async Task<Guid> OpenScreenAsync(TransportApp app, FakeAgent agent, Guid parentId, Guid? replacing = null)
    {
        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        await AnswerOfferAsync(agent);
        if (replacing is { } old)
        {
            var told = (await agent.ReceiveAsync())!.Value;
            told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(old);
            told.GetProperty("body").GetProperty("reason").GetString().Should().Be("replaced");
        }

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("sessionId").GetGuid();
    }

    private static async Task<int> CountAuditAsync(TransportApp app, string auditEvent)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.CountAsync(a => a.Event == auditEvent, Ct);
    }

    /// <summary>Quantas linhas de começo e de fim de visualização, e quantas de fechamento do canal de controle.</summary>
    private static async Task<(int ScreenOpened, int ScreenClosed, int DirectClosed)> ScreenTrailAsync(TransportApp app) =>
        (await CountAuditAsync(app, "pc_screen_opened"),
            await CountAuditAsync(app, "pc_screen_closed"),
            await CountAuditAsync(app, "pc_direct_closed"));

    private static async Task ExpectProblemAsync(HttpResponseMessage response, HttpStatusCode status, string problemType)
    {
        response.StatusCode.Should().Be(status);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/" + problemType);
    }

    /// <summary>Os dois avisos <c>revoked</c> (controle e tela), em qualquer ordem.</summary>
    private static async Task ExpectBothRevokedAsync(FakeAgent agent, Guid parentId, Guid screenId)
    {
        var closed = new List<Guid>();
        for (var i = 0; i < 2; i++)
        {
            var told = (await agent.ReceiveAsync())!.Value;
            told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
            told.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");
            closed.Add(told.GetProperty("body").GetProperty("sessionId").GetGuid());
        }

        closed.Should().BeEquivalentTo([parentId, screenId]);
    }

    /// <summary>Fecha o canal aberto agora (a pedido do dono) e consome o aviso, para o próximo ser o do que se quer provar.</summary>
    private static async Task CloseOpenChannelAsync(TransportApp app, FakeAgent agent, Guid sessionId)
    {
        using var closed = await PostAsync(app, $"{sessionId}/close", null);
        closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }
}
