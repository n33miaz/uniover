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
public sealed class PcControlTargetTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string KeyV2 = "pc.key.v2";
    private const string TargetCapability = "pc.target.v1";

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

    // ---- programa na frente (`target`) ----

    [Fact]
    public async Task KeyAndText_CarryTheProgramThatMustBeInFront_ToAnAgentThatDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TargetCapability);

        var key = PostAsync(app, "key", new { key = "W", modifiers = Ctrl, target = "browser" });
        var keyCommand = await AnswerAsync(agent);
        using var keyResponse = await Within(key);

        var text = PostAsync(app, "text", new { text = "+", target = "vlc" });
        var textCommand = await AnswerAsync(agent);
        using var textResponse = await Within(text);

        keyResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        textResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        keyCommand.GetProperty("type").GetString().Should().Be("pc.key.v1");
        SameJson(keyCommand.GetProperty("body"), "{\"key\":\"W\",\"modifiers\":[\"CTRL\"],\"target\":\"browser\"}");
        SameJson(textCommand.GetProperty("body"), "{\"text\":\"+\",\"target\":\"vlc\"}");
    }

    [Fact]
    public async Task AKeyWithAProgram_ToAnAgentThatDoesNotCheckTheWindow_Returns409_AndNothingIsSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "key", new { key = "W", modifiers = Ctrl, target = "browser" });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        var next = PostAsync(app, "key", new { key = "ENTER" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        SameJson(command.GetProperty("body"), "{\"key\":\"ENTER\"}");
    }

    [Theory]
    [InlineData("key", "{\"key\":\"W\",\"modifiers\":[\"CTRL\"],\"target\":\"youtube\"}")]
    [InlineData("text", "{\"text\":\"+\",\"target\":\"\"}")]
    public async Task AProgramOutsideTheList_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TargetCapability);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await DevicesApp.JsonAsync(response)).GetProperty("errors").TryGetProperty("target", out _).Should().BeTrue();
    }

    [Fact]
    public async Task TheAgentRefusingBecauseAnotherProgramIsInFront_Returns502_WithItsCode()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2, TargetCapability);

        var http = PostAsync(app, "key", new { key = "K", target = "browser" });
        await AnswerAsync(agent, Failed("app_not_in_front"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("app_not_in_front");
    }

    /// <summary>Compara o JSON pelo conteúdo: a ordem das propriedades é a do gerador, não do contrato.</summary>
    private static void SameJson(JsonElement actual, string expected) =>
        System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(actual.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(expected))
            .Should().BeTrue($"o corpo devia ser {expected} e foi {actual.GetRawText()}");
}
