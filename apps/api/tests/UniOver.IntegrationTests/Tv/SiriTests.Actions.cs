using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class SiriTests
{
    // ---- usar: o que passa e o que nunca passa ----

    [Fact]
    public async Task Volume_IsSentToTheAgentAsAKey_AnswersWithAShortMessage_AndIsAuditedAsSiri()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.key.v2");
        command.GetProperty("body").GetRawText().Should().Be("{\"key\":\"VOLUME_UP\"}");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("ok").GetBoolean().Should().BeTrue();
        body.GetProperty("message").GetString().Should().Be("Volume aumentado.");

        await using var db = app.Db();
        var row = await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.Key, Ct);
        row.UserId.Should().Be(setup.OwnerId, "a ordem sai na trilha com o nome de quem criou a chave");
        row.Detail.Should().Be("VOLUME_UP via=siri");
        row.TvId.Should().Be(setup.TvId);
        row.Ip.Should().Be(TvApp.ClientIp);
        row.UserAgent.Should().StartWith("Shortcuts/");
        row.Ok.Should().BeTrue();

        var token0 = await db.SiriTokens.AsNoTracking().SingleAsync(Ct);
        token0.LastUsedAt.Should().NotBeNull();
    }

    [Fact]
    public async Task TheTvInTheBodyIsOptional_ButWhenSentItMustBeTheKeysTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();

        using var other = await TriggerAsync(app, token, new { tv = Guid.NewGuid(), action = "volume_up" });
        other.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var request = TriggerAsync(app, token, new { action = "volume_up" });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command);
        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);

        await using var db = app.Db();
        var denied = await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.SiriDenied, Ct);
        denied.Ok.Should().BeFalse();
        denied.ErrorCode.Should().Be("other_tv");
        denied.UserId.Should().Be(setup.OwnerId);
    }

    [Fact]
    public async Task APressedKeyAndTheOtherActionsOfTheScope_WorkWithTheirOwnMessage()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = TriggerAsync(app, token, new { tv = setup.TvId, action = "key", key = "HOME" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("body").GetRawText().Should().Be("{\"key\":\"HOME\"}");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetProperty("message").GetString().Should().Be("Tecla enviada.");
    }

    [Fact]
    public async Task PowerOff_UsesTheSafeShutdown_AndAnswersThatTheTvWasTurnedOff()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();
        await DeclarePowerOffAsync(app, agent);

        var request = TriggerAsync(app, token, new { tv = setup.TvId, action = "power_off" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvApp.JsonAsync(response)).GetProperty("message").GetString().Should().Be("TV desligada.");
        await using var db = app.Db();
        (await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.PowerOff, Ct)).Detail.Should().Be("POWER via=siri");
    }

    [Fact]
    public async Task PowerOff_WhileTheCapabilitiesAreUnknown_AnswersReconnecting_AndSendsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync(); // sem hello: a presença logo depois de um deploy

        using var response = await Within(TriggerAsync(app, token, new { tv = setup.TvId, action = "power_off" }));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("type").GetString().Should().EndWith("/agent-offline");
        body.GetProperty("reconnecting").GetBoolean().Should().BeTrue();
        await using var db = app.Db();
        (await db.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.PowerOff, Ct)).ErrorCode.Should().Be("agent_reconnecting");
    }

    [Fact]
    public async Task PowerOff_ToAnAgentThatCannotReadThePower_SendsNothing_BecauseThePowerKeyCouldTurnTheTvOn()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.DeclareLegacyAgentAsync(agent);

        using var response = await Within(TriggerAsync(app, token, new { tv = setup.TvId, action = "power_off" }));

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("power_off_unsafe");
    }

    [Fact]
    public async Task OpeningAnApp_UsesThePackageOfTheTvList_AndAnUninstalledAppIs409()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup, new { name = "apps", tvId = setup.TvId, actions = new[] { $"app:{setup.AppId}" } });
        await using var agent = await app.ConnectAndWaitAsync();

        var request = TriggerAsync(app, token, new { tv = setup.TvId, action = "app", app = setup.AppId });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.app.launch.v1");
        command.GetProperty("body").GetProperty("target").GetProperty("value").GetString().Should().Be("com.exemplo.video");
        await TvApp.ReplyAsync(agent, command);
        using var launched = await Within(request);
        launched.StatusCode.Should().Be(HttpStatusCode.OK);

        await using (var db = app.Db())
        {
            await db.Shortcuts.Where(s => s.Id == setup.AppId).ExecuteUpdateAsync(set => set.SetProperty(s => s.Installed, false), Ct);
        }

        using var gone = await Within(TriggerAsync(app, token, new { tv = setup.TvId, action = "app", app = setup.AppId }));
        gone.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    [Theory]
    [InlineData("""{"action":"key","key":"POWER"}""")]
    [InlineData("""{"action":"key","key":"VOLUME_UP"}""")]
    [InlineData("""{"action":"key"}""")]
    [InlineData("""{"action":"volume_up","key":"HOME"}""")]
    [InlineData("""{"action":"app","app":"não é id"}""")]
    [InlineData("""{"action":"ligar"}""")]
    [InlineData("""{"action":"wake"}""")]
    [InlineData("""{}""")]
    public async Task AnInvalidAction_Returns400_AndNothingGoesToTheAgent(string json)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using var agent = await app.ConnectAndWaitAsync();

        using var response = await TriggerAsync(app, token, JsonSerializer.Deserialize<JsonElement>(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(a => a.Command != TvCommandNames.SiriTokenCreate, Ct)).Should().Be(0);
    }
}
