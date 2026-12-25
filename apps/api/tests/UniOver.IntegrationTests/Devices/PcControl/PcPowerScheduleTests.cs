using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>O desligamento agendado do PC (<c>delaySeconds</c> em <c>/api/v1/pc/power</c>): pedir, recusar, mostrar, cancelar e a trilha.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcPowerScheduleTests(PostgresFixture postgres)
{
    private const string Route = "/api/v1/pc/power";
    private const string Schedule = "pc.power.schedule.v1";
    private const string PowerCancel = "pc.power.cancel.v1";
    private const string OutcomeAck = "pc.power.outcome.ack.v1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", ["transport.keepalive.v1", "pc.control.v1", .. capabilities]);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug) is { Connected: true, HelloAt: not null }, "hello processado");
        return agent;
    }

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, object body) =>
        app.App.SendAsync(HttpMethod.Post, Route, body, app.Login.AccessToken, userAgent: "painel/1.0");

    private static async Task<JsonElement> AnswerAsync(FakeAgent agent)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        return command;
    }

    private static Task TellAsync(FakeAgent agent, Guid countdownId, string outcome, DateTimeOffset at) =>
        agent.SendTextAsync(agent.Envelope("pc.power.outcome.v1", new JsonObject
        {
            ["countdownId"] = countdownId,
            ["action"] = "SHUTDOWN",
            ["outcome"] = outcome,
            ["at"] = at.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture),
        }));

    private static async Task<JsonElement> ScheduleOfStatusAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("schedule").Clone();
    }

    /// <summary>Agenda pelo app, com o agente aceitando, e devolve a contagem.</summary>
    private static async Task<Guid> ScheduleAsync(TransportApp app, FakeAgent agent, int delaySeconds)
    {
        await PcControlTests.ConfirmPcPowerAsync(app, "SHUTDOWN");
        var due = app.App.Time.GetUtcNow().AddSeconds(delaySeconds);
        var http = PostAsync(app, new { action = "SHUTDOWN", confirm = true, delaySeconds });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("SHUTDOWN");
        command.GetProperty("body").GetProperty("delaySeconds").GetInt32().Should().Be(delaySeconds);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("at").GetDateTimeOffset().Should().BeCloseTo(due, TimeSpan.FromSeconds(1));
        return body.GetProperty("countdownId").GetGuid();
    }

    [Fact]
    public async Task AScheduledShutdown_IsSent_Audited_AndShownWithItsHour_UntilItIsCancelled()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Schedule, PowerCancel);

        var countdown = await ScheduleAsync(app, agent, 3600);

        var shown = await ScheduleOfStatusAsync(app);
        shown.GetProperty("countdownId").GetGuid().Should().Be(countdown);
        shown.GetProperty("at").GetDateTimeOffset().Should().BeCloseTo(app.App.Time.GetUtcNow().AddHours(1), TimeSpan.FromSeconds(1));
        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown", Ct);
        audit.UserId.Should().NotBeNull();
        audit.UserAgent.Should().Be("painel/1.0");
        app.App.Logs.Lines.Should().ContainSingle(line => line.Contains($"Desligamento {countdown} agendado para"));

        var cancel = PostAsync(app, new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        (await AnswerAsync(agent)).GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        (await Within(cancel)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ScheduleOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().Be(1);
    }

    [Theory]
    [InlineData("SHUTDOWN", 59)]
    [InlineData("SHUTDOWN", 86401)]
    [InlineData("RESTART", 3600)]
    [InlineData("LOCK", 3600)]
    public async Task ADelayOutOfTheLimitsOrOfPlace_Returns400_AndNothingIsAudited(string action, int delaySeconds)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Schedule, "pc.power.v2");
        await PcControlTests.ConfirmPcPowerAsync(app, action);

        using var response = await Within(PostAsync(app, new { action, confirm = true, delaySeconds }));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await DevicesApp.JsonAsync(response)).GetProperty("errors").TryGetProperty("delaySeconds", out _).Should().BeTrue();
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task WithoutTheConfirmation_OrTheRecentPasskey_TheScheduleIsRefusedAsTheShutdownIs()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Schedule);

        using var unconfirmed = await Within(PostAsync(app, new { action = "SHUTDOWN", delaySeconds = 3600 }));
        unconfirmed.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var noPasskey = await Within(PostAsync(app, new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 }));
        noPasskey.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task APcWithoutTheCapability_AnswersAsAnOlderAgent_AndNothingIsSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, PowerCancel);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        await PcControlTests.ConfirmPcPowerAsync(app, "SHUTDOWN");

        using var response = await Within(PostAsync(app, new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 }));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        // Nada foi ao agente: o próximo comando é o primeiro que ele recebe.
        var next = PostAsync(app, new { action = "LOCK" });
        (await AnswerAsync(agent)).GetProperty("body").GetProperty("action").GetString().Should().Be("LOCK");
        (await Within(next)).Dispose();
        (await ScheduleOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_shutdown"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task AnApiThatKnowsNothing_LearnsTheScheduleFromTheAgentThatConnects_WithoutAuditNorConfirmation()
    {
        // Como a API que acabou de reiniciar: o pedido foi feito antes dela.
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Schedule, PowerCancel, OutcomeAck);
        var countdown = Guid.CreateVersion7();
        var due = new DateTimeOffset(app.App.Time.GetUtcNow().AddHours(1).Ticks / TimeSpan.TicksPerSecond * TimeSpan.TicksPerSecond, TimeSpan.Zero);

        await TellAsync(agent, countdown, "scheduled", due);

        await TransportApp.WaitUntilAsync(
            async () => (await ScheduleOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "agendamento no estado");
        var shown = await ScheduleOfStatusAsync(app);
        shown.GetProperty("countdownId").GetGuid().Should().Be(countdown);
        shown.GetProperty("at").GetDateTimeOffset().Should().Be(due);

        // Nem confirmação nem linha: o próximo que o agente recebe é o cancelamento, que leva a contagem que ele mesmo disse.
        var cancel = PostAsync(app, new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        (await AnswerAsync(agent)).GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        (await Within(cancel)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ScheduleOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null);
        await using var db = app.App.Db();
        (await db.PairingAudit.Where(a => a.Event.StartsWith("pc_")).Select(a => a.Event).ToListAsync(Ct)).Should().Equal("pc_shutdown_cancelled");
        (await db.PcPowerOutcomeReceipts.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task TheScheduleSurvivesAReconnection_AndLeavesWhenTheAgentSaysSo()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        Guid countdown;
        await using (var first = await ConnectAsync(app, Schedule, PowerCancel))
        {
            countdown = await ScheduleAsync(app, first, 7200);
        }

        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        (await ScheduleOfStatusAsync(app)).GetProperty("countdownId").GetGuid().Should().Be(countdown, "o PC ainda vai desligar");

        await using var agent = await ConnectAsync(app, Schedule, PowerCancel);
        await TellAsync(agent, Guid.CreateVersion7(), "unscheduled", app.App.Time.GetUtcNow());
        (await ScheduleOfStatusAsync(app)).GetProperty("countdownId").GetGuid().Should().Be(countdown, "outra contagem não mexe nesta");
        await TellAsync(agent, countdown, "unscheduled", app.App.Time.GetUtcNow());
        await TransportApp.WaitUntilAsync(
            async () => (await ScheduleOfStatusAsync(app)).ValueKind == JsonValueKind.Null, "agendamento encerrado");
    }

    [Fact]
    public async Task AScheduleThePcSleptThrough_IsAuditedAsAFailure_WithWhoAskedForIt_HoursLater()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Schedule, PowerCancel);
        var countdown = await ScheduleAsync(app, agent, 3600);
        app.App.Time.Advance(TimeSpan.FromMinutes(71));

        await TellAsync(agent, countdown, "lost", app.App.Time.GetUtcNow());

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserId.Should().NotBeNull();
    }
}
