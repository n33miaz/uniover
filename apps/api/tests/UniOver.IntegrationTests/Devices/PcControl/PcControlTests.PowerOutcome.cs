using System.Data.Common;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Persistence;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcControlTests
{
    // ---- desfecho da contagem de energia: confirmação, reenvio e recibos ----

    [Fact]
    public async Task Power_AResendTwentyMinutesAfterALostAck_IsConfirmedWithoutASecondLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");

        // A confirmação se perdeu e o agente só volta 20 minutos depois (a lembrança da contagem já venceu).
        app.App.Time.Advance(TimeSpan.FromMinutes(20));
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        (await Within(agent.ReceiveAsync()))!.Value.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
    }

    [Theory]
    [InlineData("SHUTDOWN", "pc_shutdown", "pc_shutdown_failed")]
    [InlineData("RESTART", "pc_restart", "pc_restart_failed")]
    public async Task Power_ThatWindowsRefusesAtTheEndOfTheCountdown_IsAuditedOnceAsAFailure_ForWhoAskedForIt(
        string action, string doneEvent, string failedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);
        var countdown = await ScheduleAsync(app, agent, action, "painel/1.0");

        await SendPowerOutcomeAsync(agent, countdown, action, "refused");
        // O agente reenvia (conexão nova): a linha não se repete.
        await SendPowerOutcomeAsync(agent, countdown, action, "refused");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == failedEvent, Ct), "falha gravada");
        await Task.Delay(200, Ct);
        var done = await db.PairingAudit.SingleAsync(a => a.Event == doneEvent, Ct);
        var failed = await db.PairingAudit.SingleAsync(a => a.Event == failedEvent, Ct);
        failed.AgentId.Should().Be(app.Agent.Id);
        failed.UserId.Should().Be(done.UserId, "quem pediu");
        failed.UserAgent.Should().Be("painel/1.0");
    }

    [Fact]
    public async Task Power_TheOutcomeIsConfirmedToAnAgentThatWaitsForIt_AndAResendIsConfirmedAgainWithoutASecondLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "lost");
        var ack = (await Within(agent.ReceiveAsync()))!.Value;
        ack.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        ack.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        ack.GetProperty("body").GetProperty("outcome").GetString().Should().Be("lost");

        // A confirmação se perdeu com a conexão: o agente reenvia, a API confirma de novo e não grava outra linha.
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "lost");
        var again = (await Within(agent.ReceiveAsync()))!.Value;
        again.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_AnOutcomeWhoseAuditFailed_IsNotConfirmed_AndTheResendIsRecordedOnceForWhoAsked()
    {
        var failing = new FailFirstOutcomeAudit();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { CommandInterceptor = failing });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN", "painel/1.0");

        failing.Armed = true;
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        await TransportApp.WaitUntilAsync(() => Task.FromResult(failing.Failed), "gravação recusada");
        await Task.Delay(300, Ct);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(0);
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "o app só sabe do desfecho gravado");

        // O agente não recebeu a confirmação e reenvia: agora grava, com quem pediu, e confirma.
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        var ack = (await Within(agent.ReceiveAsync()))!.Value;
        ack.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        var failed = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct);
        failed.UserAgent.Should().Be("painel/1.0");
        (await PowerOfStatusAsync(app)).GetProperty("countdownId").GetGuid().Should().Be(countdown);
    }

    /// <summary>Quando armado, recusa a primeira gravação da linha de falha do desligamento (o banco caiu no meio).</summary>
    private sealed class FailFirstOutcomeAudit : DbCommandInterceptor
    {
        public volatile bool Armed;

        public volatile bool Failed;

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Refuse(command);
            return base.ReaderExecutingAsync(command, eventData, result, cancellationToken);
        }

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Refuse(command);
            return base.NonQueryExecutingAsync(command, eventData, result, cancellationToken);
        }

        private void Refuse(DbCommand command)
        {
            if (Armed && command.CommandText.Contains("pairing_audit", StringComparison.OrdinalIgnoreCase)
                && command.CommandText.Contains("INSERT", StringComparison.OrdinalIgnoreCase))
            {
                Armed = false;
                Failed = true;
                throw new InvalidOperationException("gravação recusada no teste");
            }
        }
    }

    /// <summary>
    /// Grava o desfecho como outra instância da API faria (ou esta mesma depois de reiniciar): memória vazia, escopo e conexão próprios,
    /// o mesmo banco. <paramref name="notices"/> é o estado de avisos dessa outra instância (um novo, se omitido).
    /// </summary>
    private static async Task RecordOnAnotherInstanceAsync(
        TransportApp app, Guid countdownId, string action, string outcome, PcPowerNotices? notices = null)
    {
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<DevicesDbContext>();
        var time = app.App.Time;
        var recorder = new PcPowerOutcomeRecorder(
            new PcPowerCountdowns(time), new UniOver.Modules.Devices.Security.PairingAuditWriter(db, time), db, time,
            notices ?? new PcPowerNotices(time));
        await recorder.RecordAsync(app.Agent.Slug, new PcPowerNotice(countdownId, action, outcome, time.GetUtcNow()), Ct);
    }

    [Fact]
    public async Task Power_AResendAfterTheApiRestarted_IsConfirmed_WithoutASecondLineNorANotice()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, OutcomeAck);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        // A instância que gravou o desfecho publicou o aviso e caiu antes de a confirmação chegar ao agente.
        var firstNotices = new PcPowerNotices(app.App.Time);
        await RecordOnAnotherInstanceAsync(app, countdown, "SHUTDOWN", "refused", firstNotices);
        var published = firstNotices.Get(app.Agent.Slug);
        published.Should().NotBeNull("a instância que gravou avisa o app");
        published!.CountdownId.Should().Be(countdown);
        published.Outcome.Should().Be("refused");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);

        // A instância de agora não sabe nada desse desfecho na memória: o agente reenvia, ela confirma e não grava de novo.
        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "refused");
        var ack = (await Within(agent.ReceiveAsync()))!.Value;
        ack.GetProperty("type").GetString().Should().Be("pc.power.outcome.ack.v1");
        ack.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "o aviso já saiu na instância que gravou");

        // Mais um reinício: de novo nada.
        await RecordOnAnotherInstanceAsync(app, countdown, "SHUTDOWN", "refused");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
        (await db.PcPowerOutcomeReceipts.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_TheSameOutcomeArrivingTwiceAtOnce_IsAuditedOnce()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var countdown = Guid.CreateVersion7();

        // Instâncias distintas, cada uma com a sua conexão: só o banco decide quem grava.
        await Race.RunTogetherAsync(
            4,
            async _ =>
            {
                await RecordOnAnotherInstanceAsync(app, countdown, "RESTART", "lost");
                return true;
            },
            Ct);

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_restart_failed", Ct)).Should().Be(1);
        (await db.PcPowerOutcomeReceipts.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_TheDailyCleanup_RemovesOnlyTheReceiptsOlderThanTwentyFiveHours()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var old = Guid.CreateVersion7();
        var recent = Guid.CreateVersion7();
        await RecordOnAnotherInstanceAsync(app, old, "SHUTDOWN", "lost");
        app.App.Time.Advance(TimeSpan.FromMinutes(2));
        await RecordOnAnotherInstanceAsync(app, recent, "SHUTDOWN", "lost");

        // O primeiro recibo passa das 25 h por um segundo; o segundo ainda tem um minuto e pouco.
        app.App.Time.Advance(UniOver.Modules.Devices.Domain.PcPowerOutcomeReceipt.Retention - TimeSpan.FromMinutes(2) + TimeSpan.FromSeconds(1));
        var results = await app.App.Services.GetRequiredService<AuditPurgeService>().RunOnceAsync(Ct);

        // O laço do serviço também pode ter rodado com o relógio adiantado: vale o que sobrou na tabela.
        results.Single(r => r.Name == PcPowerOutcomeRetention.JobName).Succeeded.Should().BeTrue();
        await using var db = app.App.Db();
        (await db.PcPowerOutcomeReceipts.Select(r => r.CountdownId).ToListAsync(Ct)).Should().Equal(recent);
        // A trilha de auditoria não é tocada por esta limpeza.
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(2);

        // O recibo que ficou segue barrando o reenvio.
        await RecordOnAnotherInstanceAsync(app, recent, "SHUTDOWN", "lost");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(2);
    }

    [Fact]
    public async Task Power_OutcomeOfACountdownTheApiDoesNotKnow_IsStillAuditedForTheAgent_WithoutAPerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await SendPowerOutcomeAsync(agent, Guid.CreateVersion7(), "SHUTDOWN", "lost");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        var failed = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct);
        failed.AgentId.Should().Be(app.Agent.Id);
        failed.UserId.Should().BeNull();
    }
}
