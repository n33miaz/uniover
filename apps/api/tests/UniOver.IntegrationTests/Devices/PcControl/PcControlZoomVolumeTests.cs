using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlZoomVolumeTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string TextV2 = "pc.text.v2";
    private const string ClickV2 = "pc.click.v2";
    private const string Zoom = "pc.pointer.zoom.v1";
    private const string Volume = "pc.volume.v1";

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

    private static async Task<bool> StatusOnlineAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("online").GetBoolean();
    }

    // ---- zoom ----

    [Fact]
    public async Task Zoom_GoesAsItsOwnMessage_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, Zoom);

        var posting = PostAsync(app, "zoom", new { steps = -3 });
        var command = await AnswerAsync(agent);
        using var response = await Within(posting);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.pointer.zoom.v1");
        SameJson(command.GetProperty("body"), "{\"steps\":-3}");
    }

    // ---- volume ----

    [Fact]
    public async Task Volume_GoesAsItsOwnMessage_ToAnAgentThatDeclaredIt_WithOnlyWhatWasAsked()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);

        var level = PostAsync(app, "volume", new { level = 35 });
        var levelCommand = await AnswerAsync(agent);
        using var levelResponse = await Within(level);
        var both = PostAsync(app, "volume", new { level = 0, muted = true });
        var bothCommand = await AnswerAsync(agent);
        using var bothResponse = await Within(both);

        new[] { levelResponse, bothResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        levelCommand.GetProperty("type").GetString().Should().Be("pc.volume.v1");
        SameJson(levelCommand.GetProperty("body"), "{\"level\":35}");
        SameJson(bothCommand.GetProperty("body"), "{\"level\":0,\"muted\":true}");
    }

    [Theory]
    [InlineData("zoom", "{\"steps\":2}")]
    [InlineData("volume", "{\"level\":20}")]
    [InlineData("volume", "{\"muted\":true}")]
    public async Task ZoomAndVolume_Return409Unsupported_ForAnAgentThatDidNotDeclareThem_AndNothingIsSent(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, ClickV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Theory]
    [InlineData("zoom", "{\"steps\":2}")]
    [InlineData("volume", "{\"level\":20}")]
    public async Task ZoomAndVolume_JustAfterTheHelloWithoutThem_AskToTryAgain_NotToUpdateTheAgent(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-reconnecting");
    }

    [Fact]
    public async Task ZoomAndVolume_CarryTheirSequenceAndEpoch_OnlyToAnAgentThatDeclaresTheDirectChannel()
    {
        const string page = "3fa9c10d7be2465a";
        await using (var app = await TransportApp.StartAsync(postgres))
        {
            await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Zoom, Volume, "pc.rtc.v1");
            var sent = new (string Path, object Body, string Type)[]
            {
                ("zoom", new { steps = 2, seq = 41, epoch = page }, "pc.pointer.zoom.v1"),
                ("volume", new { level = 12, seq = 42, epoch = page }, "pc.volume.v1"),
            };
            var expected = 41;
            foreach (var (path, body, type) in sent)
            {
                var posting = PostAsync(app, path, body);
                var command = await AnswerAsync(agent);
                using var response = await Within(posting);

                response.StatusCode.Should().Be(HttpStatusCode.NoContent, path);
                command.GetProperty("type").GetString().Should().Be(type);
                command.GetProperty("body").GetProperty("seq").GetInt32().Should().Be(expected++, path);
                command.GetProperty("body").GetProperty("epoch").GetString().Should().Be(page, path);
            }
        }

        await using var older = await TransportApp.StartAsync(postgres);
        await using var withoutDirect = await ConnectAsync(older, "transport.keepalive.v1", Capability, Zoom, Volume);
        var zoom = PostAsync(older, "zoom", new { steps = 1, seq = 9, epoch = page });
        var zoomCommand = await AnswerAsync(withoutDirect);
        using var zoomResponse = await Within(zoom);
        zoomResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        zoomCommand.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["steps"]);
    }

    [Theory]
    [InlineData("zoom", "{}")]
    [InlineData("zoom", "{\"steps\":0}")]
    [InlineData("zoom", "{\"steps\":13}")]
    [InlineData("zoom", "{\"steps\":-13}")]
    [InlineData("zoom", "{\"steps\":\"2\"}")]
    [InlineData("zoom", "{\"steps\":1.5}")]
    [InlineData("zoom", "{\"steps\":1,\"seq\":-1}")]
    [InlineData("zoom", "{\"steps\":1,\"seq\":\"7\"}")]
    [InlineData("zoom", "{\"steps\":1,\"seq\":7.5}")]
    [InlineData("zoom", "{\"steps\":1,\"epoch\":\"nao-e-hex\"}")]
    [InlineData("volume", "{}")]
    [InlineData("volume", "{\"level\":101}")]
    [InlineData("volume", "{\"level\":-1}")]
    [InlineData("volume", "{\"level\":\"20\"}")]
    [InlineData("volume", "{\"level\":40.5}")]
    [InlineData("volume", "{\"level\":10,\"seq\":-1}")]
    [InlineData("volume", "{\"level\":10,\"seq\":\"7\"}")]
    [InlineData("volume", "{\"level\":10,\"seq\":7.5}")]
    [InlineData("volume", "{\"muted\":true,\"epoch\":\"3FA9C10D7BE2465A\"}")]
    public async Task AZoomOrVolumeBodyOutsideTheContract_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, Zoom, Volume, "pc.rtc.v1");

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task ZoomAndVolume_ToAnOfflineAgent_StillAnswerOffline_NotUnsupported()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Zoom, Volume);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => !await StatusOnlineAsync(app), "agente desconectado");

        using var zoom = await PostAsync(app, "zoom", new { steps = 1 });
        using var volume = await PostAsync(app, "volume", new { level = 10 });

        zoom.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        volume.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");
}
