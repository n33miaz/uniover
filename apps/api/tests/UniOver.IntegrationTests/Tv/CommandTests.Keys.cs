using System.Net;
using System.Net.Http.Json;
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
    public async Task Key_IsSentToTheAgentAsV2WithTheCorrelationId_AndAnswersWith200()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "VOLUME_UP" });
        var command = await TvApp.NextCommandAsync(agent);

        command.GetProperty("type").GetString().Should().Be("tv.key.v2");
        command.GetProperty("source").GetString().Should().Be("api");
        command.GetProperty("target").GetString().Should().Be($"agent:{TvApp.AgentSlug}");
        command.GetProperty("body").GetRawText().Should().Be("{\"key\":\"VOLUME_UP\"}");

        await TvApp.ReplyAsync(agent, command);
        using var response = await Within(request);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("ok").GetBoolean().Should().BeTrue();
        body.GetProperty("latencyMs").GetInt32().Should().BeGreaterThanOrEqualTo(0);
    }

    [Theory]
    [InlineData("command.once.v1", "0192f1e47b3a7c2e")]
    [InlineData("tv.kind.android", null)]
    public async Task Key_CarriesTheIdOfTheTouch_OnlyToAnAgentThatDoesItOnce(string capability, string? expected)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await agent.SendHelloAsync("1.0.0", "tv.remote", capability);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(TvApp.AgentSlug)?.Capabilities.Contains(capability) == true, "hello");

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/tv/keys") { Content = JsonContent.Create(new { key = "VOLUME_UP" }) };
        request.Headers.Authorization = new("Bearer", app.Login.AccessToken);
        request.Headers.Add("X-Operation-Id", "0192f1e47b3a7c2e");
        var sending = app.Client.SendAsync(request, Ct);
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(sending);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (command.TryGetProperty("operationId", out var id) ? id.GetString() : null).Should().Be(expected);
    }

    [Fact]
    public async Task Key_OutsideTheV2List_IsSentAsV3()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "GUIDE" });
        var command = await TvApp.NextCommandAsync(agent);

        command.GetProperty("type").GetString().Should().Be("tv.key.v3");
        command.GetProperty("body").GetRawText().Should().Be("{\"key\":\"GUIDE\"}");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Key_WithANameOutsideTheContract_IsRefusedBeforeReachingTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        using var response = await Within(app.PostAsync("/api/v1/tv/keys", new { key = "FACTORY_RESET" }));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Key_WithALongPressDirection_CarriesIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "DOWN", direction = "START_LONG" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("body").GetProperty("direction").GetString().Should().Be("START_LONG");
        await TvApp.ReplyAsync(agent, command);

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData("""{"key":"NOT_A_KEY"}""")]
    [InlineData("""{"key":"volume_up"}""")]
    [InlineData("""{"key":"POWER"}""")]
    [InlineData("""{"key":"UP","direction":"SIDEWAYS"}""")]
    [InlineData("""{}""")]
    public async Task Key_WithAnInvalidBody_Returns400_AndNothingGoesToTheAgent(string json)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        using var response = await app.PostAsync("/api/v1/tv/keys", JsonNode.Parse(json));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        response.Content.Headers.ContentType!.MediaType.Should().Be("application/problem+json");
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "o que nunca chegou ao agente não é comando");
    }

    [Fact]
    public async Task Key_WithoutABody_Returns400()
    {
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync("/api/v1/tv/keys");

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Command_WithTheAgentOffline_Returns503_AndIsAudited()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();

        using var response = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var problem = await TvApp.JsonAsync(response);
        problem.GetProperty("type").GetString().Should().EndWith("/agent-offline");

        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Ok.Should().BeFalse();
        row.ErrorCode.Should().Be("agent_offline");
        row.Command.Should().Be("tv.key");
    }

    [Fact]
    public async Task Command_SentWhileTheAgentIsReconnecting_WaitsForTheSession_AndIsDelivered()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var dropped = await app.ConnectAndWaitAsync();
        await dropped.DisposeAsync();
        await TvApp.WaitUntilAsync(() => app.Presence.Get(TvApp.AgentSlug)?.Connected == false, "agente caiu");
        app.Time.Advance(TimeSpan.FromSeconds(1));

        // O toque cai dentro da janela: a presença já diz desconectado, mas o comando espera o agente voltar.
        var request = app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
        await Task.Delay(200, Ct);
        request.IsCompleted.Should().BeFalse("dentro da janela de reconexão o comando espera, não falha");

        await using var back = await app.ConnectAsync();
        var command = await TvApp.NextCommandAsync(back);
        command.GetProperty("type").GetString().Should().Be("tv.key.v2");
        await TvApp.ReplyAsync(back, command);
        using var response = await Within(request);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Ok.Should().BeTrue();
        row.ErrorCode.Should().BeNull();
    }

    [Fact]
    public async Task Command_AfterTheAgentStayedGonePastTheReconnectWindow_FailsAtOnce()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var dropped = await app.ConnectAndWaitAsync();
        await dropped.DisposeAsync();
        await TvApp.WaitUntilAsync(() => app.Presence.Get(TvApp.AgentSlug)?.Connected == false, "agente caiu");
        app.PassReconnectGrace();

        using var response = await Within(app.PostAsync("/api/v1/tv/keys", new { key = "HOME" }));

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-offline");
    }

    [Fact]
    public async Task Command_WithoutAReply_Returns504_AndIsAudited()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
        _ = await TvApp.NextCommandAsync(agent);

        using var response = await app.AdvanceWhilePendingAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-timeout");
        await using var db = app.Db();
        (await db.CommandAudit.SingleAsync(Ct)).ErrorCode.Should().Be("agent_timeout");
    }

    [Fact]
    public async Task Command_RefusedByTheAgent_Returns502_WithTheAgentErrorCode()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("TV_UNREACHABLE"));

        using var response = await Within(request);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var problem = await TvApp.JsonAsync(response);
        problem.GetProperty("type").GetString().Should().EndWith("/command-failed");
        problem.GetProperty("agentError").GetString().Should().Be("TV_UNREACHABLE");
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Ok.Should().BeFalse();
        row.ErrorCode.Should().Be("TV_UNREACHABLE");
    }

    [Fact]
    public async Task Command_WithNoAgentConfigured_Returns503_AndTheApiStillBoots()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });

        using var response = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-not-configured");
        using var state = await app.GetAsync("/api/v1/tv/state");
        state.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Audit_RecordsWhoFromWhereWhichAgentAndTheResult()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "NUM_5", direction = "SHORT" });
        await TvApp.ReplyAsync(agent, await TvApp.NextCommandAsync(agent));
        (await Within(request)).Dispose();

        var userId = await UserIdAsync(app);
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.UserId.Should().Be(userId);
        row.AgentId.Should().Be(TvApp.AgentSlug);
        row.Command.Should().Be("tv.key");
        row.Detail.Should().Be("NUM_5/SHORT");
        row.Ok.Should().BeTrue();
        row.ErrorCode.Should().BeNull();
        row.LatencyMs.Should().NotBeNull();
        row.Ip.Should().Be(TvApp.ClientIp);
        row.UserAgent.Should().Be(TvApp.UserAgentText);
        row.OccurredAt.Should().Be(app.Time.GetUtcNow());
    }
}
