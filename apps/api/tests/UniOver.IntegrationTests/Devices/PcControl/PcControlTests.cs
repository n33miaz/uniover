using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Infraestrutura compartilhada para os testes de controle do PC.
/// As classes parciais (Status, Power, PowerOutcome, Pointer, OwnPc) usam estes membros.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class PcControlTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    internal const string KeyV2 = "pc.key.v2";
    internal const string TextV2 = "pc.text.v2";
    internal const string ClickV2 = "pc.click.v2";
    internal const string Zoom = "pc.pointer.zoom.v1";
    internal const string Volume = "pc.volume.v1";
    internal const string PowerV2 = "pc.power.v2";
    internal const string Hibernate = "pc.power.hibernate.v1";
    internal const string PowerCancel = "pc.power.cancel.v1";
    internal const string OutcomeAck = "pc.power.outcome.ack.v1";
    internal const string TargetCapability = "pc.target.v1";
    internal const string OperationCapability = "pc.op.v1";
    internal const string DeviceCapability = "pc.device.v1";

    private static readonly string[] Ctrl = ["CTRL"];

    internal static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    internal static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");

    internal static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    internal static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    internal static Task<FakeAgent> ConnectPcAsync(TransportApp app) => ConnectAsync(app, "transport.keepalive.v1", Capability);

    /// <summary>O agente simulado atende o próximo comando como o de verdade: recebe e responde com o resultado.</summary>
    internal static async Task<JsonElement> AnswerAsync(FakeAgent agent, JsonNode? result = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result ?? new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        return command;
    }

    internal static JsonObject Failed(string code) =>
        new() { ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" } };

    internal static Task<HttpResponseMessage> PostAsync(
        TransportApp app, string path, object? body, string? token = null, string? operationId = null, string? userAgent = null) =>
        app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/pc/{path}", body, token ?? app.Login.AccessToken, userAgent: userAgent, operationId: operationId);

    /// <summary>O PC anuncia o favorito "navegador", como o agente faz ao conectar.</summary>
    internal static async Task AnnounceAppAsync(TransportApp app, FakeAgent agent)
    {
        await agent.SendTextAsync(agent.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(new JsonObject { ["id"] = "navegador", ["label"] = "Navegador" }),
            ["at"] = "2026-11-01T14:00:00Z",
        }));
        await TransportApp.WaitUntilAsync(async () => await StatusAppsAsync(app) == 1, "favoritos recebidos");
    }

    /// <summary>O relógio é falso: sem resposta do agente, a espera só acaba quando o teste o avança além do prazo.</summary>
    internal static async Task AdvanceUntilDoneAsync(TransportApp app, Task pending)
    {
        for (var i = 0; i < 200 && !pending.IsCompleted; i++)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(11));
            await Task.Delay(25, Ct);
        }

        pending.IsCompleted.Should().BeTrue("o prazo do comando já devia ter estourado");
    }

    internal static Task AnnounceVolumeAsync(FakeAgent agent, int level, bool muted) =>
        agent.SendTextAsync(agent.Envelope("pc.volume.state.v1", new JsonObject
        {
            ["level"] = level,
            ["muted"] = muted,
            ["at"] = "2026-11-09T14:00:00Z",
        }));

    internal static async Task<(int Level, bool Muted)?> VolumeOfStatusAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var volume = (await DevicesApp.JsonAsync(response)).GetProperty("volume");
        return volume.ValueKind == JsonValueKind.Null ? null : (volume.GetProperty("level").GetInt32(), volume.GetProperty("muted").GetBoolean());
    }

    internal static async Task<bool> StatusOnlineAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("online").GetBoolean();
    }

    private static async Task<int> StatusAppsAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("apps").GetArrayLength();
    }

    internal static async Task<Guid> UserIdAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.Agents.Where(a => a.Slug == app.Agent.Slug).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    /// <summary>Espera o servidor perder a sessão (sem mandar comando: um pedido ao vivo logo depois da queda esperaria a volta do agente).</summary>
    internal static async Task WaitUntilTheServerLostTheSessionAsync(TransportApp app)
    {
        var connections = app.App.Services.GetRequiredService<UniOver.Modules.Devices.Features.Agents.AgentConnections>();
        await TransportApp.WaitUntilAsync(() => !connections.TryGet(app.Agent.Slug, out _), "sessão encerrada no servidor");
    }

    /// <summary>
    /// Um comando ao vivo logo depois da queda (presença ainda na graça) espera a volta do agente por alguns segundos do relógio
    /// falso: o relógio anda até o pedido responder, e o que se confere é o que ele responde depois da espera.
    /// </summary>
    internal static async Task<HttpResponseMessage> PostAcrossTheShortWaitAsync(TransportApp app, string path, object? body)
    {
        var post = PostAsync(app, path, body);
        using var giveUp = new CancellationTokenSource(FakeAgent.Patience);
        while (!post.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.Delay(20, giveUp.Token);
        }

        return await post;
    }
}
