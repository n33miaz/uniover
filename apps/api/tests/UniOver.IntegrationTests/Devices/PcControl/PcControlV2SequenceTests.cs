using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlV2SequenceTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string TextV2 = "pc.text.v2";
    private const string ClickV2 = "pc.click.v2";

    private static readonly string[] Ctrl = ["CTRL"];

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

    // ---- V2 inputs with sequence and epoch (direct channel) ----

    [Fact]
    public async Task TheV2Inputs_CarryTheirSequenceAndEpoch_ToAnAgentThatDeclaresTheDirectChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, ClickV2, "pc.rtc.v1");

        const string page = "3fa9c10d7be2465a";
        var sent = new (string Path, object Body, string Type)[]
        {
            ("click", new { button = "LEFT", modifiers = Ctrl, gapMs = 100, seq = 31, epoch = page }, "pc.click.v2"),
            ("text", new { erase = 2, text = "ab", key = "ENTER", seq = 32, epoch = page }, "pc.text.v2"),
        };
        var expected = 31;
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

    [Theory]
    [InlineData("click", "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\",\"CTRL\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"modifiers\":[\"META\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"modifiers\":[\"WIN\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"gapMs\":401}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"gapMs\":-1}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"gapMs\":\"120\"}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"action\":\"DOWN\",\"modifiers\":[\"CTRL\"]}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"action\":\"UP\",\"gapMs\":50}")]
    [InlineData("text", "{\"erase\":201}")]
    [InlineData("text", "{\"erase\":-1,\"text\":\"a\"}")]
    [InlineData("text", "{\"erase\":\"3\"}")]
    [InlineData("text", "{\"text\":\"a\",\"key\":\"ESCAPE\"}")]
    [InlineData("text", "{\"erase\":0}")]
    [InlineData("text", "{\"erase\":2,\"text\":\"a\\rb\"}")]
    public async Task AV2BodyOutsideTheContract_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TextV2, ClickV2);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
