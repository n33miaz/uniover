using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Adapters;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// Testes do registro do agente (logs): pedido, resposta, auditoria e casos de erro.
/// </summary>
public sealed class RemoteCareLogsTests : RemoteCareTestBase
{
    private readonly PostgresFixture _postgres;

    public RemoteCareLogsTests(PostgresFixture postgres)
    {
        _postgres = postgres;
    }

    // ---- registro ----

    [Fact]
    public async Task Logs_ReturnsWhatTheAgentSent_AuditsTheViewAndNeverStoresOrLogsTheText()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Logs, Maintenance);

        var http = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 50 }, app.Login.AccessToken, userAgent: "painel/1.0");
        var command = await AnswerLogsAsync(agent, "linha um\nlinha dois SEGREDO-DO-REGISTRO");
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue("o registro não pode ficar em cache");
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("text").GetString().Should().Be("linha um\nlinha dois SEGREDO-DO-REGISTRO");
        body.GetProperty("lines").GetInt32().Should().Be(2);
        body.GetProperty("truncated").GetBoolean().Should().BeFalse();

        command.GetProperty("type").GetString().Should().Be("agent.logs.request.v1");
        command.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
        command.GetProperty("body").GetProperty("lines").GetInt32().Should().Be(50);
        command.GetProperty("body").EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("requestId", "lines");

        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == "agent_logs_viewed", Ct);
        audit.AgentId.Should().Be(app.Agent.Id);
        audit.UserId.Should().NotBeNull();
        audit.UserAgent.Should().Be("painel/1.0");
        app.App.Logs.Lines.Should().NotContain(l => l.Contains("SEGREDO-DO-REGISTRO", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Logs_WithoutALinesField_AsksForThreeHundred()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        var http = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), bearer: app.Login.AccessToken);
        var command = await AnswerLogsAsync(agent, "x");
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("body").GetProperty("lines").GetInt32().Should().Be(300);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1001)]
    [InlineData(-5)]
    public async Task Logs_WithLinesOutOfRange_Returns400_AndAsksTheAgentNothing(int lines)
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        using var response = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines }, app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Logs_FromAnAgentWithoutTheCapability_Returns409AgentOutdated()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");

        using var response = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-outdated");
    }

    [Fact]
    public async Task Logs_OfAnOfflineAgent_Returns503_WithoutWaiting()
    {
        await using var app = await TransportApp.StartAsync(_postgres);

        using var response = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-offline");
    }

    [Fact]
    public async Task Logs_OfARevokedOrUnknownAgent_Returns404()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        using var unknown = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{Guid.NewGuid()}/logs", new { lines = 10 }, app.Login.AccessToken);
        (await app.App.RevokeRawAsync(app.Login, app.Agent.Id)).Dispose();
        using var revoked = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);

        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        revoked.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Logs_WhenTheAgentNeverAnswers_Returns504()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        var http = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
        await agent.ReceiveAsync();
        while (!http.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(11));
            await Task.Delay(25, Ct);
        }

        using var response = await http;
        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
    }

    [Fact]
    public async Task Logs_WhenTheAgentCannotRead_Returns502_WithItsStableCodeAndNotItsText()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        var http = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Failed("log_unavailable"), command.GetProperty("id").GetGuid()));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var problem = await DevicesApp.JsonAsync(response);
        problem.GetProperty("type").GetString().Should().EndWith("/command-failed");
        problem.GetProperty("agentError").GetString().Should().Be("log_unavailable");
        problem.ToString().Should().NotContain("texto livre do agente");

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "agent_logs_viewed", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Logs_WhenTheReportNeverComes_Returns502LogsMissing()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        var http = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), command.GetProperty("id").GetGuid()));
        while (!http.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(3));
            await Task.Delay(25, Ct);
        }

        using var response = await http;
        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/logs-missing");
    }

    [Fact]
    public async Task Logs_ARepeatedRequestWhileOneIsInProgress_Returns409Busy()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        var first = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        using var second = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);

        second.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(second)).GetProperty("type").GetString().Should().EndWith("/logs-in-progress");

        // O primeiro segue valendo e termina normalmente.
        var requestId = command.GetProperty("body").GetProperty("requestId").GetGuid();
        var commandId = command.GetProperty("id").GetGuid();
        await agent.SendTextAsync(agent.Envelope(Logs, LogsBody(requestId, "ok"), commandId));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), commandId));
        using var done = await Within(first);
        done.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Logs_ARecordFromAnotherAgentWithTheSameRequestId_IsIgnored()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        var other = await app.PairAnotherAsync("Outro PC");
        await using var agent = await ConnectAsync(app, Logs);
        await using var impostor = await FakeAgent.ConnectAsync(app.Server, other.Slug, other.Token);
        await impostor.SendHelloAsync("9.9.9", Logs);

        var http = app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        var requestId = command.GetProperty("body").GetProperty("requestId").GetGuid();
        var commandId = command.GetProperty("id").GetGuid();

        // O outro agente conhece o requestId (hipótese pior) e manda o registro dele: não vale.
        await impostor.SendTextAsync(impostor.Envelope(Logs, LogsBody(requestId, "TEXTO-DO-OUTRO-PC"), commandId));
        await TransportApp.WaitUntilAsync(
            () => app.App.Logs.Lines.Any(l => l.Contains("ninguém espera", StringComparison.Ordinal)), "registro alheio descartado");
        await agent.SendTextAsync(agent.Envelope(Logs, LogsBody(requestId, "TEXTO-DO-PC-CERTO"), commandId));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), commandId));
        using var response = await Within(http);

        (await DevicesApp.JsonAsync(response)).GetProperty("text").GetString().Should().Be("TEXTO-DO-PC-CERTO");
    }

    [Fact]
    public async Task Logs_AreRateLimitedPerAccount()
    {
        await using var app = await TransportApp.StartAsync(_postgres);

        for (var i = 0; i < 12; i++)
        {
            using var response = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        using var limited = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, app.Login.AccessToken);
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Logs_GuestGets403_AndAnonymousGets401()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs, Maintenance);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow());

        using var asGuest = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 }, guest.Login.AccessToken);
        using var anonymous = await app.App.SendAsync(HttpMethod.Post, LogsUrl(app), new { lines = 10 });
        using var guestMaintenance = await app.App.SendAsync(HttpMethod.Post, MaintenanceUrl(app), new { action = "restart" }, guest.Login.AccessToken);
        using var anonymousMaintenance = await app.App.SendAsync(HttpMethod.Post, MaintenanceUrl(app), new { action = "restart" });

        asGuest.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        guestMaintenance.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymousMaintenance.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }
}
