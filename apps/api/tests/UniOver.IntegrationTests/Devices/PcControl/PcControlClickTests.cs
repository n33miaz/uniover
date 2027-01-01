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
public sealed class PcControlClickTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string ClickV2 = "pc.click.v2";

    private static readonly string[] CtrlShift = ["CTRL", "SHIFT"];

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

    // ---- click ----

    [Fact]
    public async Task Click_ThatFitsTheV1_GoesAsV1_EvenToAnAgentThatKnowsTheV2()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, ClickV2);

        var http = PostAsync(app, "click", new { button = "LEFT", action = "DOUBLE", modifiers = Array.Empty<string>(), gapMs = 0 });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.click.v1");
        SameJson(command.GetProperty("body"), "{\"button\":\"LEFT\",\"action\":\"DOUBLE\"}");
    }

    [Fact]
    public async Task Click_WithModifiersOrAGap_GoesAsV2_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, ClickV2);

        var withModifiers = PostAsync(app, "click", new { button = "LEFT", modifiers = CtrlShift });
        var modifiersCommand = await AnswerAsync(agent);
        using var modifiersResponse = await Within(withModifiers);
        var withGap = PostAsync(app, "click", new { button = "LEFT", gapMs = 140 });
        var gapCommand = await AnswerAsync(agent);
        using var gapResponse = await Within(withGap);

        new[] { modifiersResponse, gapResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        modifiersCommand.GetProperty("type").GetString().Should().Be("pc.click.v2");
        SameJson(modifiersCommand.GetProperty("body"), "{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\",\"SHIFT\"]}");
        SameJson(gapCommand.GetProperty("body"), "{\"button\":\"LEFT\",\"gapMs\":140}");
    }

    [Theory]
    [InlineData("{\"button\":\"LEFT\",\"modifiers\":[\"CTRL\"]}")]
    [InlineData("{\"button\":\"LEFT\",\"gapMs\":120}")]
    public async Task Click_ThatNeedsTheV2_Returns409Unsupported_ForAnOlderAgent_AndNothingIsSent(string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "click", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");

        var next = PostAsync(app, "click", new { button = "LEFT" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.click.v1");
    }

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");
}
