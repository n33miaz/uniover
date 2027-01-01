using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Guards;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class CommandTests
{
    [Fact]
    public async Task PowerOff_NeedsOnlyTheLogin_AndALegacyAgentReceivesPower()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.DeclareLegacyAgentAsync(agent);

        // Sem confirmação por passkey: o dono decidiu que desligar a TV não a exige.
        var request = app.PostAsync("/api/v1/tv/power/off");
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.key.v2");
        command.GetProperty("body").GetProperty("key").GetString().Should().Be("POWER");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Command.Should().Be("tv.power-off");
        row.Ok.Should().BeTrue();
    }

    [Fact]
    public async Task PowerOff_Safe_ToAnAgentWithTheCapability_SendsTheSafeMessage_AndAnswersOff()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);

        var request = app.PostAsync("/api/v1/tv/power/off", new { mode = "safe" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        command.GetProperty("body").GetRawText().Should().Be("{}");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("ok").GetBoolean().Should().BeTrue();
        body.GetProperty("outcome").GetString().Should().Be("off");
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Command.Should().Be("tv.power-off");
        row.Ok.Should().BeTrue();
    }

    [Fact]
    public async Task PowerOff_Safe_WhenTheCapabilityDisappears_SendsNoPowerKey()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.kind.android");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(TvApp.AgentSlug)?.Capabilities.Contains("tv.power.off.v1") == false,
            "retirada da capacidade de desligar com leitura");

        using var response = await Within(app.PostAsync("/api/v1/tv/power/off", new { mode = "safe" }));
        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("power_off_unsafe");
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "nenhum comando foi enviado ao agente");
    }

    [Fact]
    public async Task PowerOff_WithAnEmptyBody_ToAnAgentWithTheCapability_UsesTheSafeShutdown_NeverThePowerKey()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);

        var request = app.PostAsync("/api/v1/tv/power/off");
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetProperty("outcome").GetString().Should().Be("off");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PowerOff_WhileTheCapabilitiesAreUnknown_AnswersReconnecting_AndSendsNothing(bool safeMode)
    {
        // Conectado, mas sem o hello: é a presença logo depois de a API subir. POWER às cegas ligaria uma TV desligada.
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        app.Presence.Get(TvApp.AgentSlug)!.Capabilities.Should().BeEmpty();

        using var response = await Within(safeMode
            ? app.PostAsync("/api/v1/tv/power/off", new { mode = "safe" })
            : app.PostAsync("/api/v1/tv/power/off"));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("type").GetString().Should().EndWith("/agent-offline");
        body.GetProperty("reconnecting").GetBoolean().Should().BeTrue();
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Ok.Should().BeFalse();
        row.ErrorCode.Should().Be("agent_reconnecting");

        // Nada chegou ao agente: depois do hello o mesmo pedido já segue pelo desligar seguro.
        await DeclarePowerOffAsync(app, agent);
        var retry = app.PostAsync("/api/v1/tv/power/off");
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(agent, command);
        using var retried = await Within(retry);
        retried.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task PowerOff_Safe_WhenTheAgentFoundTheTvAlreadyOff_AnswersAnOutcomeInsteadOfAnError()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);

        var request = app.PostAsync("/api/v1/tv/power/off", new { mode = "safe" });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("already_off"));

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetProperty("outcome").GetString().Should().Be("already_off");
    }

    [Theory]
    [InlineData("uncertain")]
    [InlineData("offline")]
    [InlineData("failed")]
    public async Task PowerOff_Safe_WhenTheAgentCouldNotTurnItOff_Answers502WithItsCode(string code)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);

        var request = app.PostAsync("/api/v1/tv/power/off", new { mode = "safe" });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed(code));

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be(code);
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Ok.Should().BeFalse();
        row.ErrorCode.Should().Be(code);
    }

    [Fact]
    public async Task PowerOff_WithAModeOutsideTheContract_Returns400_AndNothingReachesTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);

        using var response = await Within(app.PostAsync("/api/v1/tv/power/off", new { mode = "force" }));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task PowerOff_WhileTheAgentIsInTheReconnectWindow_AnswersReconnecting_AndSendsNoBlindPower()
    {
        // Um agente antigo que cai para se atualizar pode voltar já novo: a tecla POWER entregue na volta ligaria a TV.
        await using var app = await TvApp.StartAsync(postgres);
        await using (var old = await app.ConnectAndWaitAsync())
        {
            await app.DeclareLegacyAgentAsync(old);
        }

        await TvApp.WaitUntilAsync(() => app.Presence.Get(TvApp.AgentSlug)?.Connected == false, "queda do agente");
        var request = app.PostAsync("/api/v1/tv/power/off");
        using var response = await Within(request);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("type").GetString().Should().EndWith("/agent-offline");
        body.GetProperty("reconnecting").GetBoolean().Should().BeTrue();
        await using var db = app.Db();
        (await db.CommandAudit.SingleAsync(Ct)).ErrorCode.Should().Be("agent_reconnecting");

        // Quando ele volta, o mesmo pedido segue pelo desligar seguro.
        await using var back = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, back);
        var retry = app.PostAsync("/api/v1/tv/power/off");
        var command = await TvApp.NextCommandAsync(back);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(back, command);
        (await Within(retry)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task PowerOff_Anonymous_Returns401()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync("/api/v1/tv/power/off", bearer: null);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }
}
