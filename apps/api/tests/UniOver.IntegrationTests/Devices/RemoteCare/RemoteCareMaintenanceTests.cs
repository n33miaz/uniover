using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Adapters;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// Testes de manutenção do agente: reiniciar, atualizar, rollback, step-up e casos de erro.
/// </summary>
public sealed class RemoteCareMaintenanceTests : RemoteCareTestBase
{
    private readonly PostgresFixture _postgres;

    public RemoteCareMaintenanceTests(PostgresFixture postgres)
    {
        _postgres = postgres;
    }

    // ---- manutenção ----

    [Fact]
    public async Task Maintenance_WithoutThePasskeyConfirmation_Returns403StepUpRequired_AndTouchesNothing()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Maintenance);

        using var response = await app.App.SendAsync(
            HttpMethod.Post, MaintenanceUrl(app), new { action = "restart" }, app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var problem = await DevicesApp.JsonAsync(response);
        problem.GetProperty("type").GetString().Should().EndWith("/step-up-required");
        problem.GetProperty("action").GetString().Should().Be(StepUpAction);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("agent_restart") || a.Event.StartsWith("agent_update"), Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData("restart", "agent_restart_requested")]
    [InlineData("update", "agent_update_requested")]
    public async Task Maintenance_AfterThePasskey_TellsTheAgent_AndAudits(string action, string auditEvent)
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Maintenance);
        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

        var http = app.App.SendAsync(HttpMethod.Post, MaintenanceUrl(app), new { action }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), command.GetProperty("id").GetGuid()));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("action").GetString().Should().Be(action);
        body.GetProperty("accepted").GetBoolean().Should().BeTrue();
        command.GetProperty("type").GetString().Should().Be("agent.maintenance.v1");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be(action);

        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == auditEvent, Ct);
        audit.AgentId.Should().Be(app.Agent.Id);
        audit.UserId.Should().NotBeNull();
    }

    [Fact]
    public async Task Maintenance_WhenTheAppDisconnectsAfterTheRequestLeft_IsStillAudited()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Maintenance);
        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

        using var page = new CancellationTokenSource();
        var http = app.App.SendAsync(
            HttpMethod.Post, MaintenanceUrl(app), new { action = "restart" }, app.Login.AccessToken, abandon: page.Token);
        var command = (await agent.ReceiveAsync())!.Value;
        await page.CancelAsync();
        // Dá ao servidor tempo de ver o pedido abandonado antes de o agente responder.
        await Task.Delay(250, Ct);
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), command.GetProperty("id").GetGuid()));

        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.App.Db();
                return await db.PairingAudit.AnyAsync(a => a.Event == "agent_restart_requested" && a.UserId != null, Ct);
            },
            "linha de auditoria da manutenção");
        // Só termina depois que o servidor conclui o pedido abandonado, por isso vem no fim.
        await FluentActions.Awaiting(() => http).Should().ThrowAsync<OperationCanceledException>();
    }

    [Fact]
    public async Task Maintenance_WithAnUnknownAction_Returns400_AfterTheConfirmation()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Maintenance);
        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

        foreach (var action in new object?[] { "format-disk", "", null })
        {
            using var response = await app.App.SendAsync(
                HttpMethod.Post, MaintenanceUrl(app), new { action }, app.Login.AccessToken);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, $"ação {action ?? "nula"}");
        }
    }

    [Fact]
    public async Task Maintenance_OnAnOutdatedAgent_Returns409_AndOnAFailureReturns502_WithoutAuditing()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

        await using (var old = await ConnectAsync(app, "transport.keepalive.v1"))
        {
            using var outdated = await app.App.SendAsync(
                HttpMethod.Post, MaintenanceUrl(app), new { action = "update" }, app.Login.AccessToken);
            outdated.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await DevicesApp.JsonAsync(outdated)).GetProperty("type").GetString().Should().EndWith("/agent-outdated");
        }

        await using var agent = await ConnectAsync(app, Maintenance);
        var http = app.App.SendAsync(HttpMethod.Post, MaintenanceUrl(app), new { action = "update" }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Failed("maintenance_unavailable"), command.GetProperty("id").GetGuid()));
        using var failed = await Within(http);

        failed.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(failed)).GetProperty("agentError").GetString().Should().Be("maintenance_unavailable");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "agent_update_requested", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task NextHello_IgnoresWhatThePreviousConnectionLeftInPresence()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        Func<bool> helloArrived;
        await using (var old = await ConnectAsync(app, "transport.keepalive.v1"))
        {
            helloArrived = NextHello(app);
            helloArrived().Should().BeFalse("only the previous connection said hello");
        }

        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "agente desconectado");
        helloArrived().Should().BeFalse("the previous connection left, and its version stays in presence");

        await using var agent = await ConnectAsync(app, Maintenance);
        helloArrived().Should().BeTrue();
        app.Presence.Get(app.Agent.Slug)!.Capabilities.Should().Equal(Maintenance);
    }

    [Fact]
    public async Task Maintenance_AConfirmationForAnotherAction_DoesNotCount()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Maintenance);
        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmApproveAsync(app.Login, authenticator);

        using var response = await app.App.SendAsync(
            HttpMethod.Post, MaintenanceUrl(app), new { action = "restart" }, app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(response)).GetProperty("action").GetString().Should().Be(StepUpAction);
    }

    // ---- rollback ----

    [Fact]
    public async Task Rollback_NeedsTheStepUp_AndAPreviousVersionTheAgentReported()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState("updated", Installed), "transport.keepalive.v1", Maintenance);

        using var withoutStepUp = await app.App.SendAsync(
            HttpMethod.Post, MaintenanceUrl(app), new { action = "rollback" }, app.Login.AccessToken);
        withoutStepUp.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(withoutStepUp)).GetProperty("type").GetString().Should().EndWith("/step-up-required");

        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);
        using var noPrevious = await app.App.SendAsync(
            HttpMethod.Post, MaintenanceUrl(app), new { action = "rollback" }, app.Login.AccessToken);

        noPrevious.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(noPrevious)).GetProperty("type").GetString().Should().EndWith("/no-previous-version");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "agent_rollback_requested", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Rollback_AfterThePasskey_TellsTheAgentToGoBack_AndAudits()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState("updated", Installed, Previous), "transport.keepalive.v1", Maintenance);
        (await ListedAsync(app)).GetProperty("canRollback").GetBoolean().Should().BeTrue();
        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);

        var http = app.App.SendAsync(HttpMethod.Post, MaintenanceUrl(app), new { action = "rollback" }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Ok(), command.GetProperty("id").GetGuid()));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("action").GetString().Should().Be("rollback");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("rollback");
        await using var db = app.App.Db();
        var audit = await db.PairingAudit.SingleAsync(a => a.Event == "agent_rollback_requested", Ct);
        audit.AgentId.Should().Be(app.Agent.Id);
        audit.UserId.Should().NotBeNull();
    }

    [Fact]
    public async Task Rollback_AGuestGets403_AndWhenTheAgentRefusesNothingIsAudited()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState("updated", Installed, Previous), "transport.keepalive.v1", Maintenance);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow());
        using var asGuest = await app.App.SendAsync(
            HttpMethod.Post, MaintenanceUrl(app), new { action = "rollback" }, guest.Login.AccessToken);
        asGuest.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var (devices, authenticator) = await WithPasskeyAsync(app);
        using var _ = authenticator;
        await devices.ConfirmStepUpAsync(app.Login, authenticator, StepUpAction);
        var http = app.App.SendAsync(HttpMethod.Post, MaintenanceUrl(app), new { action = "rollback" }, app.Login.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", Failed("no_previous_version"), command.GetProperty("id").GetGuid()));
        using var refused = await Within(http);

        refused.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(refused)).GetProperty("agentError").GetString().Should().Be("no_previous_version");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "agent_rollback_requested", Ct)).Should().Be(0);
    }
}
