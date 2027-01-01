using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

[Collection(PostgresGroup.Name)]
public sealed class PcControlDeviceApprovalTests(PostgresFixture postgres)
{
    internal const string Capability = "pc.control.v1";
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

    // ---- aparelho (envelope) ----

    [Fact]
    public async Task ThePointerOfADeviceThePcHasNotApproved_Gets403Too_FromTheStateTheAgentReported_WithoutAMessagePerMove()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, DeviceCapability);

        using var first = await PostAsync(app, "pointer", new { dx = 1, dy = 1 });
        var envelope = (await Within(agent.ReceiveAsync()))!.Value;
        var device = envelope.GetProperty("deviceId").GetString()!;
        first.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await agent.SendTextAsync(agent.Envelope("pc.device.state.v1", new JsonObject
        {
            ["deviceId"] = device,
            ["state"] = "pending",
            ["at"] = "2026-11-01T14:00:00Z",
        }));

        await TransportApp.WaitUntilAsync(
            async () => (await PostAsync(app, "pointer", new { dx = 1, dy = 1 })).StatusCode == HttpStatusCode.Forbidden,
            "movimento recusado com 403");
        using var refused = await PostAsync(app, "pointer", new { dx = 2, dy = 2 });
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(refused)).GetProperty("type").GetString().Should().EndWith("pc-device-pending");

        await agent.SendTextAsync(agent.Envelope("pc.device.state.v1", new JsonObject
        {
            ["deviceId"] = device,
            ["state"] = "denied",
            ["at"] = "2026-11-01T14:00:01Z",
        }));
        await TransportApp.WaitUntilAsync(
            async () => (await DevicesApp.JsonAsync(await PostAsync(app, "pointer", new { dx = 1, dy = 1 })))
                .GetProperty("type").GetString()!.EndsWith("pc-device-denied", StringComparison.Ordinal),
            "negado");
        await agent.SendTextAsync(agent.Envelope("pc.device.state.v1", new JsonObject
        {
            ["deviceId"] = device,
            ["state"] = "approved",
            ["at"] = "2026-11-01T14:00:02Z",
        }));
        await TransportApp.WaitUntilAsync(
            async () => (await PostAsync(app, "pointer", new { dx = 1, dy = 1 })).StatusCode == HttpStatusCode.NoContent,
            "aprovado limpa o aviso");
    }

    [Theory]
    [InlineData("device_pending", "pc-device-pending")]
    [InlineData("device_denied", "pc-device-denied")]
    [InlineData("device_unknown", "pc-device-unknown")]
    public async Task ADeviceTheOwnerHasNotApproved_Returns403WithAClearType(string agentCode, string problemType)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, DeviceCapability);

        var http = PostAsync(app, "key", new { key = "ENTER" });
        await AnswerAsync(agent, Failed(agentCode));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("type").GetString().Should().EndWith(problemType);
        body.GetRawText().Should().NotContain("texto livre do agente");
    }
}
