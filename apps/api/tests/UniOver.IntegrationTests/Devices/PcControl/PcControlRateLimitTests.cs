using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlRateLimitTests(PostgresFixture postgres)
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

    // ---- limite de taxa do movimento ----

    [Fact]
    public async Task Pointer_HasItsOwnWideLimit_NotTheOneOfOrdinaryCommands()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        for (var i = 0; i < 350; i++)
        {
            using var response = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
            response.StatusCode.Should().Be(HttpStatusCode.NoContent, $"o pedido {i} cabe no balde do movimento");
        }
    }

    [Fact]
    public async Task PointerLimit_AllowsTwoDevicesOfTheSameAccountDrivingAtFullRate()
    {
        await using var app = await TransportApp.StartAsync(postgres);

        var policy = app.App.Services.GetRequiredService<IOptionsMonitor<RateLimitPolicyOptions>>().Get(RateLimitPolicies.PcPointer);

        policy.Permitted.Should().BeGreaterThanOrEqualTo(6000);
        policy.WindowSeconds.Should().Be(60);
        policy.Partition.Should().Be("user");
    }

    // ---- limite de taxa: clique, tecla, texto e mídia têm balde próprio, acima dos 300 por minuto dos comandos comuns ----
    [Fact]
    public async Task ClickKeyTextAndMedia_ShareOneBucketOfSixHundredPerMinute_SeparateFromTheOrdinaryCommands()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        using var stop = new CancellationTokenSource();

        var pump = Task.Run(
            async () =>
            {
                try
                {
                    while (!stop.IsCancellationRequested)
                    {
                        await AnswerAsync(agent);
                    }
                }
                catch (Exception ex) when (ex is OperationCanceledException or TimeoutException or InvalidOperationException or System.Net.WebSockets.WebSocketException or ObjectDisposedException)
                {
                }
            },
            Ct);

        (string Path, object Body)[] inputs =
        [
            ("click", new { button = "LEFT" }),
            ("key", new { key = "ENTER" }),
            ("text", new { text = "a" }),
            ("media", new { action = "VOLUME_UP" }),
        ];
        for (var i = 0; i < 600; i++)
        {
            var (path, body) = inputs[i % inputs.Length];
            using var response = await PostAsync(app, path, body);
            response.StatusCode.Should().Be(HttpStatusCode.NoContent, $"o pedido {i} ({path}) cabe no balde de entrada do PC");
        }

        using var limited = await PostAsync(app, "key", new { key = "ENTER" });
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests, "o balde de entrada tem teto: 600 por minuto");

        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        status.StatusCode.Should().Be(HttpStatusCode.OK);

        await stop.CancelAsync();
    }
}
