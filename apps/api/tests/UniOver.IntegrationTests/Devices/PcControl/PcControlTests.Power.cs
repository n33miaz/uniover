using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcControlTests
{
    // ---- energia ----

    internal static async Task ConfirmPcPowerAsync(TransportApp app, string action, TimeSpan? lifetime = null)
    {
        if (action is not ("SHUTDOWN" or "RESTART" or "LOGOFF"))
        {
            return;
        }

        var token = new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken);
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
        db.StepUpConfirmations.Add(StepUpConfirmation.Create(
            Guid.Parse(token.Subject), Guid.Parse(token.GetClaim("sid").Value), "devices.pc-power",
            app.App.Time.GetUtcNow(), lifetime ?? TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    [Theory]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    public async Task Power_WithoutRecentPasskey_Returns403BeforeSending(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);

        using var response = await Within(PostAsync(app, "power", new { action, confirm = true }));
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var details = await DevicesApp.JsonAsync(response);
        details.GetProperty("type").GetString().Should().EndWith("/step-up-required");
        details.GetProperty("action").GetString().Should().Be("devices.pc-power");

        // Uma confirmação vencida vale tanto quanto nenhuma.
        await ConfirmPcPowerAsync(app, action, TimeSpan.FromSeconds(1));
        app.App.Time.Advance(TimeSpan.FromSeconds(2));
        using var expired = await Within(PostAsync(app, "power", new { action, confirm = true }));
        expired.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Theory]
    [InlineData("SLEEP")]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    [InlineData("HIBERNATE")]
    public async Task EveryActionThatLosesWorkOrDropsTheConnection_WithoutTheConfirmation_Return400_AndNothingIsSentOrAudited(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await PostAsync(app, "power", new { action });
        using var explicitlyFalse = await PostAsync(app, "power", new { action, confirm = false });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        explicitlyFalse.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData("LOCK", false, "pc_lock")]
    [InlineData("SLEEP", true, "pc_sleep")]
    [InlineData("SHUTDOWN", true, "pc_shutdown")]
    [InlineData("CANCEL_SHUTDOWN", false, "pc_shutdown_cancelled")]
    public async Task Power_IsAuditedOnlyAfterTheAgentConfirmed(string action, bool confirm, string expectedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await ConfirmPcPowerAsync(app, action);
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", new { action, confirm }, app.Login.AccessToken, userAgent: "painel/1.0");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        // Desligar devolve a contagem aceita (o id do comando que o agente recebeu); as outras ações, nada.
        if (action == "SHUTDOWN")
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("countdownId").GetGuid().Should().Be(command.GetProperty("id").GetGuid());
        }
        else
        {
            response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be(action);
        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == expectedEvent, Ct);
        audit.AgentId.Should().Be(app.Agent.Id);
        audit.UserId.Should().NotBeNull();
        audit.UserAgent.Should().Be("painel/1.0");
    }

    [Theory]
    [InlineData("RESTART", true, "pc_restart")]
    [InlineData("LOGOFF", true, "pc_logoff")]
    [InlineData("HIBERNATE", true, "pc_hibernate")]
    [InlineData("MONITOR_OFF", false, "pc_monitor_off")]
    public async Task NewPowerActions_GoAsTheV2_ToAnAgentThatDeclaredIt_AndAreAuditedAfterTheAgentConfirmed(
        string action, bool confirm, string expectedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2, Hibernate);

        await ConfirmPcPowerAsync(app, action);
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", confirm ? new { action, confirm } : new { action }, app.Login.AccessToken, userAgent: "painel/1.0");
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(action == "RESTART" ? HttpStatusCode.OK : HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.power.v2");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be(action);
        await using var db = app.App.Db();
        (await db.PairingAudit.SingleAsync(a => a.Event == expectedEvent, Ct)).AgentId.Should().Be(app.Agent.Id);
    }

    [Theory]
    [InlineData("LOCK", "pc.power.v1")]
    [InlineData("CANCEL_SHUTDOWN", "pc.power.v1")]
    public async Task TheOldPowerActions_KeepGoingAsTheV1_EvenToAnAgentThatKnowsTheV2(string action, string type)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);

        var http = PostAsync(app, "power", new { action });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be(type);
    }

    [Theory]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    [InlineData("HIBERNATE")]
    [InlineData("MONITOR_OFF")]
    public async Task NewPowerActions_Return409Unsupported_ForAnOlderAgent_AndNothingIsSentOrAudited(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O esquema fechado da v1 do agente antigo recusaria a ação: a API barra na borda e o site esconde o botão.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        await ConfirmPcPowerAsync(app, action);
        using var response = await PostAsync(app, "power", new { action, confirm = true });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);

        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
    }

    [Fact]
    public async Task Hibernate_Returns409Unsupported_ForAnAgentWithTheV2ButHibernationOff_AndNothingIsSentOrAudited()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O agente só declara a capacidade de hibernar com a hibernação ligada no PC: sem ela o pedido nem sai.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        using var response = await PostAsync(app, "power", new { action = "HIBERNATE", confirm = true });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);

        // As outras ações da v2 seguem valendo para o mesmo agente.
        var next = PostAsync(app, "power", new { action = "MONITOR_OFF" });
        var command = await AnswerAsync(agent);
        using var nextResponse = await Within(next);
        nextResponse.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("MONITOR_OFF");
    }

    [Fact]
    public async Task TheStatus_ListsTheHibernateCapability_OnlyWhenTheAgentDeclaredIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2, Hibernate);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        var capabilities = (await DevicesApp.JsonAsync(response)).GetProperty("capabilities").EnumerateArray().Select(c => c.GetString()).ToList();
        capabilities.Should().Contain([PowerV2, Hibernate]);
    }

    [Fact]
    public async Task ARestartRefusedByTheAgent_IsAuditedAsAFailedAttempt_NotAsDone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2, Hibernate);

        var http = PostAsync(app, "power", new { action = "HIBERNATE", confirm = true });
        await AnswerAsync(agent, Failed("hibernation_unavailable"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("hibernation_unavailable");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_hibernate", Ct)).Should().Be(0, "não foi feito");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_hibernate_failed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_RefusedByTheAgent_IsAuditedAsAFailedAttempt_NotAsDone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        var http = PostAsync(app, "power", new { action = "LOCK" });
        await AnswerAsync(agent, Failed("failed"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_lock", Ct)).Should().Be(0, "não foi feito");
        var attempt = await db.PairingAudit.SingleAsync(a => a.Event == "pc_lock_failed", Ct);
        attempt.AgentId.Should().Be(app.Agent.Id);
        attempt.UserId.Should().NotBeNull();
    }

    [Fact]
    public async Task Power_WithoutAnAnswerInTime_Returns504_AndTheAttemptIsAuditedBecauseTheAgentMayHaveActed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await ConfirmPcPowerAsync(app, "SHUTDOWN");
        var http = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true });
        await Within(agent.ReceiveAsync());
        await AdvanceUntilDoneAsync(app, http);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown", Ct)).Should().Be(0);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(1);
    }

    [Theory]
    [InlineData(true, "pc_shutdown")]
    [InlineData(false, "pc_shutdown_failed")]
    public async Task Power_WhenTheAppDisconnectsAfterTheCommandLeft_IsStillAudited(bool accepted, string expectedEvent)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        await ConfirmPcPowerAsync(app, "SHUTDOWN");
        using var page = new CancellationTokenSource();
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", new { action = "SHUTDOWN", confirm = true }, app.Login.AccessToken, abandon: page.Token);
        var command = (await agent.ReceiveAsync())!.Value;
        await page.CancelAsync();
        // Dá ao servidor tempo de ver o pedido abandonado antes de o agente responder.
        await Task.Delay(250, Ct);
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", accepted ? new JsonObject { ["ok"] = true } : Failed("failed"), command.GetProperty("id").GetGuid()));

        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.App.Db();
                return await db.PairingAudit.AnyAsync(a => a.Event == expectedEvent && a.UserId != null, Ct);
            },
            "linha de auditoria do desligamento");
        // Só termina depois que o servidor conclui o pedido abandonado, por isso vem no fim.
        await FluentActions.Awaiting(() => http).Should().ThrowAsync<OperationCanceledException>();
    }

    private static Task SendPowerOutcomeAsync(
        FakeAgent agent, Guid countdownId, string action, string outcome, string at = "2026-11-21T14:00:00Z") =>
        agent.SendTextAsync(agent.Envelope("pc.power.outcome.v1", new JsonObject
        {
            ["countdownId"] = countdownId,
            ["action"] = action,
            ["outcome"] = outcome,
            ["code"] = 5,
            ["at"] = at,
        }));

    /// <summary>Agenda a contagem pelo app e devolve o identificador dela (o id do comando que o agente recebeu).</summary>
    private static async Task<Guid> ScheduleAsync(TransportApp app, FakeAgent agent, string action, string? userAgent = null)
    {
        await ConfirmPcPowerAsync(app, action);
        var http = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/power", new { action, confirm = true }, app.Login.AccessToken, userAgent: userAgent);
        var command = await AnswerAsync(agent);
        using var response = await Within(http);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var countdown = command.GetProperty("id").GetGuid();
        (await DevicesApp.JsonAsync(response)).GetProperty("countdownId").GetGuid().Should().Be(countdown);
        return countdown;
    }

    [Theory]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    public async Task Power_AForcedCloseTheSheetDidNotWarnOf_IsRefused_AndNothingIsSentOrAudited(string action)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // A folha foi montada com um agente que não força; quem recebe o pedido não declara isso.
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerV2);
        await ConfirmPcPowerAsync(app, action);

        using var response = await Within(PostAsync(app, "power", new { action, confirm = true, forcedCloseWarned = false }));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-power-forced-close");
        // Nada foi ao agente: o próximo comando é o primeiro que ele recebe.
        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        (await Within(next)).Dispose();
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_shutdown") || a.Event.StartsWith("pc_restart"), Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(null, false)]
    [InlineData(false, true)]
    public async Task Power_AShutdownTheSheetCovers_GoesToTheAgent(bool? warned, bool closesWithoutForce)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(
            app, ["transport.keepalive.v1", Capability, .. closesWithoutForce ? new[] { PowerCancel } : []]);
        await ConfirmPcPowerAsync(app, "SHUTDOWN");

        var http = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true, forcedCloseWarned = warned });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
    }

    [Fact]
    public async Task Power_TheCancelCarriesTheCountdownOnScreen_ToAnAgentThatChecksIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerCancel);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        var http = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
    }

    [Fact]
    public async Task Power_TheCancelGoesWithoutTheCountdown_ToAnOlderAgent_WhoseBodyIsClosed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        var http = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = countdown });
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("body").TryGetProperty("countdownId", out _).Should().BeFalse();
    }

    [Fact]
    public async Task Power_ACancelOfAnotherCountdown_KeepsWhoAskedForTheCurrentOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, PowerCancel);
        var older = await ScheduleAsync(app, agent, "SHUTDOWN");
        await SendPowerOutcomeAsync(agent, older, "SHUTDOWN", "cancelled");
        var current = await ScheduleAsync(app, agent, "SHUTDOWN", "painel/1.0");

        // O botão ainda aberto de outro celular cancela a contagem que ele mostrava: o agente confere e diz que ela já acabou.
        var cancel = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = older });
        await AnswerAsync(agent, Failed("power_countdown_gone"));
        using (var response = await Within(cancel))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-power-countdown-gone");
        }

        await SendPowerOutcomeAsync(agent, current, "SHUTDOWN", "refused");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserAgent.Should().Be("painel/1.0");
        // Nada foi cancelado por quem apertou: nenhuma linha de cancelamento além da do PC.
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled" && a.UserId != null, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Power_AnOlderAgent_NeverGetsABlindCancelForACountdownThatAlreadyEnded()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));
        // A foi cancelada no aviso do PC; B foi agendada em outro celular; a primeira tela ainda mostra A.
        var shown = await ScheduleAsync(app, agent, "SHUTDOWN");
        await SendPowerOutcomeAsync(agent, shown, "SHUTDOWN", "cancelled");
        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct), "cancelamento no PC gravado");
        var live = await ScheduleAsync(app, agent, "SHUTDOWN", "painel/1.0");

        using var response = await PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN", countdownId = shown });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-power-countdown-gone");
        // Nada foi ao agente: o próximo comando é o primeiro que ele recebe.
        var next = PostAsync(app, "key", new { key = "A" });
        var command = await AnswerAsync(agent);
        (await Within(next)).Dispose();
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
        // B segue lembrada, com quem a pediu.
        await SendPowerOutcomeAsync(agent, live, "SHUTDOWN", "refused");
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserAgent.Should().Be("painel/1.0");
    }

    private static async Task<JsonElement> PowerOfStatusAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("power").Clone();
    }

    [Fact]
    public async Task Status_ShowsTheLostCountdown_WithItsIdAndTheTimeItHappened_UntilANewCountdownStarts()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null);

        var lost = Guid.CreateVersion7();
        await SendPowerOutcomeAsync(agent, lost, "RESTART", "lost", "2026-11-21T13:59:00Z");
        await TransportApp.WaitUntilAsync(
            async () => (await PowerOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "desfecho no estado");
        var power = await PowerOfStatusAsync(app);
        power.GetProperty("countdownId").GetGuid().Should().Be(lost);
        power.GetProperty("action").GetString().Should().Be("RESTART");
        power.GetProperty("outcome").GetString().Should().Be("lost");
        power.GetProperty("at").GetDateTimeOffset().Should().Be(DateTimeOffset.Parse("2026-11-21T13:59:00Z", System.Globalization.CultureInfo.InvariantCulture), "a hora do evento");

        await ScheduleAsync(app, agent, "SHUTDOWN");
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "o desfecho era da contagem anterior");
    }

    [Fact]
    public async Task Power_LateOutcomeOfAnOlderCountdown_NeverHidesTheCurrentOne_NorTakesItsPerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var older = await ScheduleAsync(app, agent, "SHUTDOWN");
        var cancel = PostAsync(app, "power", new { action = "CANCEL_SHUTDOWN" });
        await AnswerAsync(agent);
        (await Within(cancel)).Dispose();
        var current = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, older, "SHUTDOWN", "refused");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_failed", Ct), "falha gravada");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_failed", Ct)).UserId.Should().BeNull("a contagem antiga foi cancelada");
        (await PowerOfStatusAsync(app)).ValueKind.Should().Be(JsonValueKind.Null, "a contagem de agora segue viva");

        // O desfecho da contagem de agora, sim, chega ao app e leva quem pediu.
        await SendPowerOutcomeAsync(agent, current, "SHUTDOWN", "refused");
        await TransportApp.WaitUntilAsync(
            async () => (await PowerOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "desfecho no estado");
        (await PowerOfStatusAsync(app)).GetProperty("countdownId").GetGuid().Should().Be(current);
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct) == 2, "segunda falha");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed" && a.UserId != null, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task Power_CancelledOnThePc_IsAuditedAsACancel_WithoutAPerson_AndReachesTheApp()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var countdown = await ScheduleAsync(app, agent, "SHUTDOWN");

        await SendPowerOutcomeAsync(agent, countdown, "SHUTDOWN", "cancelled");

        await TransportApp.WaitUntilAsync(
            async () => (await PowerOfStatusAsync(app)).ValueKind == JsonValueKind.Object, "desfecho no estado");
        (await PowerOfStatusAsync(app)).GetProperty("outcome").GetString().Should().Be("cancelled");
        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct), "cancelamento gravado");
        (await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).UserId.Should().BeNull();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_failed", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task APowerCommandWithNoLiveSession_SentNothing_SoLeavesNoAuditLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        await ConfirmPcPowerAsync(app, "SHUTDOWN");
        using var response = await PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Power_IsLimitedPerAccountToAFewPerMinute()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        // O limite é de 20 por minuto; o PC fora do ar responde 503 sem esperar, então dá para esgotá-lo depressa.
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        for (var i = 0; i < 20; i++)
        {
            using var response = await PostAsync(app, "power", new { action = "LOCK" });
            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        using var limited = await PostAsync(app, "power", new { action = "LOCK" });
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }
}
