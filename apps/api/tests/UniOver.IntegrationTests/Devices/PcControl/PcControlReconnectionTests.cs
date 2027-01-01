using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.Agents;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlReconnectionTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";

    internal static CancellationToken Ct => TestContext.Current.CancellationToken;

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

    private static async Task<int> StatusAppsAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("apps").GetArrayLength();
    }

    /// <summary>Espera o servidor perder a sessão (sem mandar comando: um pedido ao vivo logo depois da queda esperaria a volta do agente).</summary>
    private static async Task WaitUntilTheServerLostTheSessionAsync(TransportApp app)
    {
        var connections = app.App.Services.GetRequiredService<AgentConnections>();
        await TransportApp.WaitUntilAsync((Func<bool>)(() => !connections.TryGet(app.Agent.Slug, out _)), "sessão encerrada no servidor");
    }

    /// <summary>
    /// Um comando ao vivo logo depois da queda (presença ainda na graça) espera a volta do agente por alguns segundos do relógio
    /// falso: o relógio anda até o pedido responder, e o que se confere é o que ele responde depois da espera.
    /// </summary>
    private static async Task<HttpResponseMessage> PostAcrossTheShortWaitAsync(TransportApp app, string path, object? body)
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

    // ---- queda do canal: o comando ao vivo espera só uma volta muito curta e nunca chega atrasado depois dela ----

    [Fact]
    public async Task InsideThePresenceGrace_EveryCommandFailsAs503AfterTheShortWait_AndNothingArrivesWhenThePcComesBack()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PresenceGraceSeconds = 150 });
        var agent = await ConnectPcAsync(app);
        await AnnounceAppAsync(app, agent);
        await agent.DisposeAsync();
        await WaitUntilTheServerLostTheSessionAsync(app);
        app.Presence.Get(app.Agent.Slug)!.Connected.Should().BeTrue("a presença segue verde durante a graça");

        (string Path, object? Body)[] commands =
        [
            ("pointer", new { dx = 5, dy = 5 }),
            ("click", new { button = "LEFT" }),
            ("key", new { key = "ENTER" }),
            ("text", new { text = "olá" }),
            ("media", new { action = "VOLUME_UP" }),
            ("power", new { action = "SLEEP", confirm = true }),
            ("apps/navegador/launch", null),
        ];
        foreach (var (path, body) in commands)
        {
            using var response = await Within(PostAcrossTheShortWaitAsync(app, path, body));

            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, path);
            (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting", path);
        }

        await using var back = await ConnectPcAsync(app);
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                using var afterwards = await PostAsync(app, "pointer", new { dx = 77, dy = 0 });
                return afterwards.StatusCode == HttpStatusCode.NoContent;
            },
            "sessão nova aceitando comandos");
        var first = (await Within(back.ReceiveAsync()))!.Value;

        first.GetProperty("type").GetString().Should().Be("pc.pointer.v1");
        first.GetProperty("body").GetProperty("dx").GetInt32().Should().Be(77, "nada do que foi pedido durante a queda é entregue depois");
    }

    [Fact]
    public async Task Pointer_WithNoLiveSession_FailsAs503_AfterOnlyTheShortWait()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PresenceGraceSeconds = 150 });
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await WaitUntilTheServerLostTheSessionAsync(app);

        using var zero = await Within(PostAcrossTheShortWaitAsync(app, "pointer", new { dx = 0, dy = 0 }));
        zero.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable, "o sinal de vida também falha, depois da espera curta");
        using var response = await Within(PostAcrossTheShortWaitAsync(app, "pointer", new { dx = 9, dy = 9, scrollY = 120 }));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting");
    }
}
