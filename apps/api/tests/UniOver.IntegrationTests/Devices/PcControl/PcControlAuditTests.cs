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
public sealed class PcControlAuditTests(PostgresFixture postgres)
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

    /// <summary>O relógio é falso: sem resposta do agente, a espera só acaba quando o teste o avança além do prazo.</summary>
    private static async Task AdvanceUntilDoneAsync(TransportApp app, Task pending)
    {
        for (var i = 0; i < 200 && !pending.IsCompleted; i++)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(11));
            await Task.Delay(25, Ct);
        }

        pending.IsCompleted.Should().BeTrue("o prazo do comando já devia ter estourado");
    }

    // ---- falha do agente ----

    [Fact]
    public async Task AFailureOfTheAgent_Returns502_WithOnlyItsStableCode()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "key", new { key = "ENTER" });
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("agentError").GetString().Should().Be("failed");
        body.GetRawText().Should().NotContain("texto livre do agente");
    }

    // ---- auditoria ----

    [Fact]
    public async Task KeysRefusedByTheAgent_NeverEnterTheAuditTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "key", new { key = "ENTER" });
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    // ---- o texto digitado nunca vai a log nem a auditoria ----

    [Fact]
    public async Task TheTypedText_NeverReachesAnyLogLineOrAuditRow_WhateverHappensToTheCommand()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        var secret = "segredo-" + Guid.NewGuid().ToString("N");
        var bodies = new List<string>();

        var done = PostAsync(app, "text", new { text = secret });
        var delivered = await AnswerAsync(agent);
        using var okResponse = await Within(done);
        delivered.GetProperty("body").GetProperty("text").GetString().Should().Be(secret);
        okResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var refused = PostAsync(app, "text", new { text = secret });
        await AnswerAsync(agent, Failed("failed"));
        using var refusedResponse = await Within(refused);
        bodies.Add(await refusedResponse.Content.ReadAsStringAsync(Ct));

        var silent = PostAsync(app, "text", new { text = secret });
        await Within(agent.ReceiveAsync());
        await AdvanceUntilDoneAsync(app, silent);
        using var timedOut = await Within(silent);
        bodies.Add(await timedOut.Content.ReadAsStringAsync(Ct));

        using var invalid = await PostAsync(app, "text", new { text = secret + "\r" });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        bodies.Add(await invalid.Content.ReadAsStringAsync(Ct));

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        using var offline = await PostAsync(app, "text", new { text = secret });
        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        bodies.Add(await offline.Content.ReadAsStringAsync(Ct));

        refusedResponse.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        timedOut.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        bodies.Should().NotContain(b => b.Contains(secret, StringComparison.Ordinal), "nem a resposta devolve o texto");
        app.App.Logs.Lines.Should().NotBeEmpty("a captura de log estava ligada");
        app.App.Logs.Lines.Should().NotContain(l => l.Contains(secret, StringComparison.Ordinal), "o texto pode ser senha");

        await using var db = app.App.Db();
        var rows = await db.PairingAudit.AsNoTracking().ToListAsync(Ct);
        rows.Should().NotContain(r => r.Event.StartsWith("pc_", StringComparison.Ordinal), "texto não entra na trilha");
        JsonSerializer.Serialize(rows).Should().NotContain(secret);
    }
}
