using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PowerSchedule;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class PowerScheduleTests
{
    [Fact]
    public async Task DueWhileOffline_IsRetriedInsteadOfClosed_AndEndsAsMissedOncePastTheCeiling()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using (var scope = app.Services.CreateAsyncScope())
        {
            var worker = scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>();
            (await worker.RunOnceAsync(Ct)).Should().Be(1, "o pedido voltou à fila, e a rodada segue");
            (await worker.RunOnceAsync(Ct)).Should().Be(0, "em espera até a próxima tentativa");
        }
        await using (var db = app.Db())
        {
            (await db.PowerSchedules.SingleAsync(Ct)).Status.Should().Be(Schedule.Pending, "deploy no minuto combinado não perde o agendamento");
            (await db.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerOff, Ct)).Should().Be(0);
        }

        app.Time.Advance(ScheduledPowerOffDispatcher.NotReadyRetryAfter + TimeSpan.FromSeconds(1));
        await SetDueAgoAsync(app, ScheduledPowerOffDispatcher.MaxLateness + TimeSpan.FromMinutes(1));
        await using var nextRound = app.Services.CreateAsyncScope();
        await nextRound.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct);

        await WaitForResultAsync(app, "missed");
        await using var check = app.Db();
        (await check.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerOff, Ct)).Should().Be(1);
    }

    private static async Task<DateTimeOffset?> NextWakeAsync(TvApp app)
    {
        await using var scope = app.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<IPowerOffQueue>().NextWakeAsync(Ct);
    }

    [Fact]
    public async Task NextWake_IsTheEarliestUsefulInstant_OfPendingRequestsAndDispatchLeases()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        (await NextWakeAsync(app)).Should().BeNull("sem pedido em aberto o laço só dorme a reserva");

        var due = app.Time.GetUtcNow().AddHours(1);
        await ScheduleAsync(app, tvId, due);
        (await NextWakeAsync(app)).Should().Be(due, "pendente: a hora combinada");

        // Devolvido à fila (o agente não estava pronto): a espera da nova tentativa só conta depois da hora combinada.
        await SetDueAgoAsync(app, TimeSpan.FromSeconds(30));
        var retryAt = app.Time.GetUtcNow().AddSeconds(15);
        await app.ExecuteSqlAsync($"UPDATE tv.power_schedules SET lease_until = '{retryAt:O}'");
        (await NextWakeAsync(app)).Should().Be(retryAt, "já devido e em espera: acorda ao fim da espera, não em laço apertado");

        var leaseEnds = app.Time.GetUtcNow().AddMinutes(2);
        await app.ExecuteSqlAsync($"UPDATE tv.power_schedules SET status = 'dispatching', lease_until = '{leaseEnds:O}'");
        (await NextWakeAsync(app)).Should().Be(leaseEnds, "enviando: a recuperação só age depois do fim da reserva");

        await app.ExecuteSqlAsync("UPDATE tv.power_schedules SET status = 'completed', lease_until = NULL");
        (await NextWakeAsync(app)).Should().BeNull("encerrado não tem trabalho");
    }

    [Fact]
    public async Task TheHostLoop_SendsThePowerOffAtTheAgreedInstant_WithoutAnyPollingTick()
    {
        // Sem o ajuste Manual: o laço do host é quem dorme até a hora combinada, acordado pelo sinal do agendamento.
        await using var app = await TvApp.StartAsync(postgres);
        var tvId = await ConfigureAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains("tv.power.off.v1") == true,
            "capacidade de desligamento seguro");

        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddMinutes(30));
        var next = TvApp.NextCommandAsync(agent);
        // O relógio falso só anda quando o teste manda; o laço pode ainda estar armando a espera, então o relógio segue em passos
        // curtos (cada um alcança a hora combinada no máximo a 1 s dela) até o comando sair.
        app.Time.Advance(TimeSpan.FromMinutes(29));
        while (!next.IsCompleted)
        {
            app.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.Delay(20, Ct);
        }

        var command = await next;
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(agent, command);
        await WaitForResultAsync(app, "off");
    }

    [Fact]
    public async Task DueLongerAgoThanTheCeiling_FinishesAsMissedWithAudit_AndSendsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains("tv.power.off.v1") == true,
            "capacidade de desligamento seguro");
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddHours(1));
        await SetDueAgoAsync(app, ScheduledPowerOffDispatcher.MaxLateness + TimeSpan.FromMinutes(1));

        await using var scope = app.Services.CreateAsyncScope();
        await scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct);

        await WaitForResultAsync(app, "missed");
        await using var db = app.Db();
        var audit = await db.CommandAudit.SingleAsync(x => x.Command == TvCommandNames.PowerOff, Ct);
        audit.Ok.Should().BeFalse();
        audit.ErrorCode.Should().Be("missed");
        audit.Detail.Should().Be("scheduled");
        audit.LatencyMs.Should().BeNull("nada foi enviado ao agente");

        // O agente não recebeu nada: a primeira coisa que chega é a tecla de prova, não o desligar.
        var key = app.PostAsync("/api/v1/tv/keys", new { key = "MUTE" });
        var received = await TvApp.NextCommandAsync(agent);
        received.GetProperty("type").GetString().Should().Be("tv.key.v2");
        received.GetProperty("body").GetProperty("key").GetString().Should().Be("MUTE");
        await TvApp.ReplyAsync(agent, received);
        using var response = await key.WaitAsync(TimeSpan.FromSeconds(15), Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task DueJustInsideTheCeiling_StillSendsTheSafePowerOff()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains("tv.power.off.v1") == true,
            "capacidade de desligamento seguro");
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddHours(1));
        await SetDueAgoAsync(app, ScheduledPowerOffDispatcher.MaxLateness - TimeSpan.FromMinutes(1));

        await using var scope = app.Services.CreateAsyncScope();
        var run = scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(agent, command);
        await run;

        await WaitForResultAsync(app, "off");
    }
}
