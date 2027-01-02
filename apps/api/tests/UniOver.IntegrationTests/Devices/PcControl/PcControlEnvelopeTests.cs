using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlEnvelopeTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
    private const string OperationCapability = "pc.op.v1";
    private const string DeviceCapability = "pc.device.v1";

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

    // ---- operação e aparelho (envelope) ----

    [Fact]
    public async Task ACommandCarriesTheOperationOfTheRequestAndTheDevice_ToAnAgentThatDeclaresThem()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OperationCapability, DeviceCapability);

        var http = PostAsync(
            app, "key", new { key = "ENTER" }, operationId: "0192f1e47b3a7c2e",
            userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("operationId").GetString().Should().Be("0192f1e47b3a7c2e");
        command.GetProperty("deviceName").GetString().Should().Be("iPhone (Safari)");
        command.GetProperty("deviceId").GetString().Should().MatchRegex("^[0-9a-f]{32}$");
        command.GetRawText().Should().NotContain("Mozilla");
    }

    [Fact]
    public async Task WithoutAValidOperationHeader_TheApiMakesUpTheCode_AndNeverRepeatsTheText()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OperationCapability);

        var http = PostAsync(app, "key", new { key = "ENTER" }, operationId: "tecla A agora");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("operationId").GetString().Should().MatchRegex("^[0-9a-f]{16}$");
        command.TryGetProperty("deviceId", out _).Should().BeFalse("o agente não declarou a aprovação de aparelho");
    }

    [Fact]
    public async Task AnOlderAgentGetsAnEnvelopeWithoutTheNewFields()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "key", new { key = "ENTER" }, operationId: "0192f1e47b3a7c2e");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.EnumerateObject().Select(p => p.Name).Should().NotContain(["operationId", "deviceId", "deviceName"]);
    }

    [Fact]
    public async Task ThePointer_CarriesTheDeviceButNeverAnOperation()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OperationCapability, DeviceCapability);

        using var response = await PostAsync(app, "pointer", new { dx = 3, dy = 1 }, operationId: "0192f1e47b3a7c2e");
        var envelope = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        envelope.TryGetProperty("operationId", out _).Should().BeFalse("o movimento é alta taxa e não entra no registro");
        envelope.TryGetProperty("deviceId", out _).Should().BeTrue();
    }

    [Theory]
    [InlineData("0192f1e47b3a7c2e")]
    [InlineData(null)]
    public async Task AScroll_CarriesTheIdOfTheTouch_OnlyWhenTheAppSentOne(string? operationId)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", "command.once.v1", Capability, OperationCapability);

        using var response = await PostAsync(app, "pointer", new { dx = 0, dy = 0, scrollY = 120 }, operationId: operationId);
        var envelope = (await Within(agent.ReceiveAsync()))!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (envelope.TryGetProperty("operationId", out var id) ? id.GetString() : null).Should().Be(operationId);
    }
}
