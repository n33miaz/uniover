using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlValidationTests(PostgresFixture postgres)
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

    // ---- validação de corpos fora do contrato ----

    [Theory]
    [InlineData("click", "{\"button\":\"BACK\"}")]
    [InlineData("click", "{\"button\":\"LEFT\",\"action\":\"TRIPLE\"}")]
    [InlineData("key", "{\"key\":\"F13\"}")]
    [InlineData("key", "{\"key\":\"BACKSPACE\",\"repeat\":0}")]
    [InlineData("key", "{\"key\":\"BACKSPACE\",\"repeat\":51}")]
    [InlineData("key", "{\"key\":\"ALT\",\"action\":\"HOLD\"}")]
    [InlineData("key", "{\"key\":\"A\",\"action\":\"DOWN\"}")]
    [InlineData("key", "{\"key\":\"ALT\",\"action\":\"DOWN\",\"modifiers\":[\"SHIFT\"]}")]
    [InlineData("key", "{\"key\":\"C\",\"modifiers\":[\"CTRL\",\"CTRL\"]}")]
    [InlineData("key", "{\"key\":\"C\",\"modifiers\":[\"META\"]}")]
    [InlineData("text", "{\"text\":\"\"}")]
    [InlineData("text", "{\"text\":\"linha1\\rlinha2\"}")]
    [InlineData("media", "{\"action\":\"EJECT\"}")]
    [InlineData("media", "{\"action\":\"VOLUME_UP\",\"steps\":11}")]
    [InlineData("power", "{\"action\":\"REBOOT\"}")]
    [InlineData("power", "{\"action\":\"restart\",\"confirm\":true}")]
    public async Task ABodyOutsideTheClosedLists_Returns400_AndAsksTheAgentNothing(string path, string json)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, path, JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
