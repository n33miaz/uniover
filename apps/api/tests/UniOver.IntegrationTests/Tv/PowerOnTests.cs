using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Ligar a TV pelo computador: a mensagem própria para o agente que a declara, o desfecho na resposta e, para o agente que
/// não a conhece, o mesmo aquecimento de <c>/wake</c>.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PowerOnTests(PostgresFixture postgres)
{
    private const string Url = "/api/v1/tv/power/on";

    private const string Capability = "tv.power.on.v1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task AnnounceAsync(TvApp app, FakeAgent agent, params string[] capabilities)
    {
        await agent.SendHelloAsync("2.0.0", capabilities);
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(TvApp.AgentSlug)?.Capabilities.Contains(capabilities[^1], StringComparer.Ordinal) == true,
            "capacidades do agente");
    }

    [Theory]
    [InlineData(null, "on")]
    [InlineData("already_on", "already_on")]
    [InlineData("waking", "waking")]
    [InlineData("uncertain", "uncertain")]
    public async Task PowerOn_SendsTheMessage_AndAnswersWhichOfTheFourResultsItWas(string? code, string outcome)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.kind.android", Capability);

        var request = app.PostAsync(Url);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.on.v1");
        command.GetProperty("body").GetRawText().Should().Be("{}");
        await TvApp.ReplyAsync(agent, command, code is null ? null : TvApp.Failed(code));

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("ok").GetBoolean().Should().BeTrue();
        body.GetProperty("outcome").GetString().Should().Be(outcome);
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Command.Should().Be("tv.wake");
        row.Detail.Should().Be("POWER");
        row.Ok.Should().Be(outcome != "uncertain");
        row.ErrorCode.Should().Be(outcome == "uncertain" ? "uncertain" : null);
    }

    [Fact]
    public async Task PowerOn_WhenTheAgentFails_Answers502WithItsCode()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.kind.android", Capability);

        var request = app.PostAsync(Url);
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("tv_unreachable"));

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await TvApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("tv_unreachable");
        await using var db = app.Db();
        var row = await db.CommandAudit.SingleAsync(Ct);
        row.Ok.Should().BeFalse();
        row.ErrorCode.Should().Be("tv_unreachable");
    }

    [Fact]
    public async Task PowerOn_ToAnAgentWithoutTheCapability_SendsTheSameAsWake_AndAnswersTheSame()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.power.off.v1");

        using var response = await Within(app.PostAsync(Url));
        var command = await TvApp.NextCommandAsync(agent);

        command.GetProperty("type").GetString().Should().Be("tv.wake.v1");
        response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        (await response.Content.ReadAsStringAsync(Ct)).Should().BeEmpty();
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "aquecer a sessão não é uma ação na TV");
    }

    [Fact]
    public async Task Wake_ToAnAgentThatTurnsTheTvOn_StillOnlyWarmsTheSession()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", Capability);

        using var response = await Within(app.PostAsync("/api/v1/tv/wake"));

        response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        (await TvApp.NextCommandAsync(agent)).GetProperty("type").GetString().Should().Be("tv.wake.v1");
    }

    [Fact]
    public async Task PowerOn_WithTheAgentOffline_Returns503()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();

        using var response = await app.PostAsync(Url);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/agent-offline");
    }

    [Fact]
    public async Task PowerOn_WithoutTheControlPermission_IsRefused_AndNothingReachesTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", Capability);
        var guest = await app.NewHouseGuestAsync("Desligar", ["module:tv", "tv:power"], 41);

        using var refused = await app.SendAsync(HttpMethod.Post, Url, bearer: guest.Login.AccessToken);
        using var anonymous = await app.PostAsync(Url, bearer: null);

        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var wake = await Within(app.PostAsync("/api/v1/tv/wake"));
        (await TvApp.NextCommandAsync(agent)).GetProperty("type").GetString().Should().Be("tv.wake.v1", "o pedido recusado não chegou ao agente");
    }

    [Fact]
    public async Task PowerOn_SharesTheLimitOfTheOtherCommands()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { CommandsPermitted = 1 });
        app.PassReconnectGrace();

        using var allowed = await app.PostAsync("/api/v1/tv/wake");
        using var limited = await app.PostAsync(Url);

        allowed.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }
}
