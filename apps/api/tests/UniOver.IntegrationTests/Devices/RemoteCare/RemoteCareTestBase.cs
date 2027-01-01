using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Adapters;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.ListAgents;
using UniOver.Modules.Devices.Features.RemoteCare;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// Base class for Remote Care integration tests providing shared helpers and constants.
/// </summary>
[Collection(PostgresGroup.Name)]
public abstract class RemoteCareTestBase
{
    protected const string Logs = "agent.logs.v1";
    protected const string Maintenance = "agent.maintenance.v1";
    protected const string StepUpAction = "devices.agent-maintenance";

    protected static CancellationToken Ct => TestContext.Current.CancellationToken;

    internal static string LogsUrl(TransportApp app) => $"/api/v1/devices/agents/{app.Agent.Id}/logs";

    internal static string MaintenanceUrl(TransportApp app) => $"/api/v1/devices/agents/{app.Agent.Id}/maintenance";

    internal static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    internal static Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities) =>
        ConnectWithUpdateAsync(app, null, capabilities);

    internal static async Task<FakeAgent> ConnectWithUpdateAsync(TransportApp app, JsonObject? update, params string[] capabilities)
    {
        var helloArrived = NextHello(app);
        var agent = await app.ConnectAsync();
        var hello = new JsonObject
        {
            ["agentVersion"] = "0.1.0+3f2a9c1d4e5b",
            ["capabilities"] = new JsonArray([.. capabilities.Select(c => (JsonNode)JsonValue.Create(c)!)]),
            ["os"] = "Windows 11 (10.0.26200)",
            ["tv"] = new JsonObject { ["kind"] = "android", ["host"] = "192.168.0.20" },
        };
        if (update is not null)
        {
            hello["update"] = update;
        }

        await agent.SendTextAsync(agent.Envelope("agent.hello.v1", hello));
        await TransportApp.WaitUntilAsync(helloArrived, "hello processado");
        return agent;
    }

    /// <summary>
    /// Tells when the hello of the NEXT connection was processed. Presence keeps the version and the capabilities of the
    /// previous connection until the server attaches the new one, so a version alone does not say whose hello it was.
    /// Call it before connecting.
    /// </summary>
    internal static Func<bool> NextHello(TransportApp app)
    {
        var previous = app.Presence.Get(app.Agent.Slug)?.SessionId;
        return () => app.Presence.Get(app.Agent.Slug) is { AgentVersion: not null, SessionId: { } current } && current != previous;
    }

    internal static JsonObject Ok() => new() { ["ok"] = true };

    internal static JsonObject Failed(string code) =>
        new() { ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" } };

    internal static JsonObject LogsBody(Guid requestId, string text, bool truncated = false) => new()
    {
        ["requestId"] = requestId.ToString(),
        ["text"] = text,
        ["lines"] = text.Split('\n').Length,
        ["truncated"] = truncated,
        ["at"] = "2026-10-24T14:00:01Z",
    };

    /// <summary>O agente simulado recebe o pedido do registro e responde como o de verdade: o quadro e depois o resultado.</summary>
    internal static async Task<JsonElement> AnswerLogsAsync(FakeAgent agent, string text, bool truncated = false)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var requestId = command.GetProperty("body").GetProperty("requestId").GetGuid();
        var commandId = command.GetProperty("id").GetGuid();
        await agent.SendTextAsync(agent.Envelope(Logs, LogsBody(requestId, text, truncated), commandId));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), commandId));
        return command;
    }

    internal static async Task<(DevicesApp, VirtualAuthenticator)> WithPasskeyAsync(TransportApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.App.RegisterPasskeyAsync(app.Login, authenticator);
        return (app.App, authenticator);
    }

    // ---- estado da atualização ----

    protected const string Installed = "3f2a9c1d4e5b6a7988776655443322110fedcba9";
    protected const string Newer = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
    protected const string Previous = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";

    protected static JsonObject UpdateState(string outcome, string? latest = null, string? previous = null, string? reason = null)
    {
        var update = new JsonObject
        {
            ["outcome"] = outcome,
            ["installedSha"] = Installed,
            ["installedAt"] = "2026-10-20T09:15:00Z",
            ["checkedAt"] = "2026-10-24T13:40:00Z",
            ["nextCheckAt"] = "2026-10-24T19:55:00Z",
        };
        if (latest is not null)
        {
            update["latestSha"] = latest;
        }

        if (previous is not null)
        {
            update["previousSha"] = previous;
        }

        if (reason is not null)
        {
            update["reason"] = reason;
        }

        return update;
    }

    internal static async Task<JsonElement> ListedAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).EnumerateArray().Single().Clone();
    }
}
