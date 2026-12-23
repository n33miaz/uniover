using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// O aviso da tela de espera: o celular segura um prazo curto e a API o repassa ao agente (<c>tv.permission.lease.v1</c>),
/// que só então deixa a TV mostrar um pedido. A API não guarda nada: uma via, sem resposta, sem auditoria.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PermissionLeaseTests(PostgresFixture postgres)
{
    private const string Url = "/api/v1/tv/permission/lease";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task AnnounceAsync(TvApp app, FakeAgent agent, params string[] capabilities)
    {
        await agent.SendHelloAsync("2.0.0", capabilities);
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains(capabilities[^1], StringComparer.Ordinal) == true,
            "capacidades do agente");
    }

    /// <summary>O próximo comando que o agente recebe é o sinal de teste: nada do aviso ficou na frente dele.</summary>
    private static async Task AssertNothingElseWasSentAsync(TvApp app, FakeAgent agent)
    {
        var probe = app.PostAsync("/api/v1/tv/wake");
        var next = await TvApp.NextCommandAsync(agent);
        next.GetProperty("type").GetString().Should().Be("tv.wake.v1");
        await TvApp.ReplyAsync(agent, next);
        (await Within(probe)).Dispose();
    }

    [Fact]
    public async Task Lease_IsRelayedWithItsIdAndTheConfiguredSeconds_WithoutReplyOrAudit()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.permission.lease.v1");
        var leaseId = Guid.NewGuid();

        using var response = await Within(app.PostAsync(Url, new { leaseId, active = true }));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("supported").GetBoolean().Should().BeTrue();
        body.GetProperty("seconds").GetInt32().Should().Be(15);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.permission.lease.v1");
        command.GetProperty("body").GetProperty("leaseId").GetGuid().Should().Be(leaseId);
        command.GetProperty("body").GetProperty("seconds").GetInt32().Should().Be(15);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0);
        await AssertNothingElseWasSentAsync(app, agent);
    }

    [Fact]
    public async Task Lease_Closing_SendsZeroSecondsAndReturnsZero()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.permission.lease.v1");
        var leaseId = Guid.NewGuid();

        using var response = await Within(app.PostAsync(Url, new { leaseId, active = false }));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("supported").GetBoolean().Should().BeTrue();
        body.GetProperty("seconds").GetInt32().Should().Be(0);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.permission.lease.v1");
        command.GetProperty("body").GetProperty("leaseId").GetGuid().Should().Be(leaseId);
        command.GetProperty("body").GetProperty("seconds").GetInt32().Should().Be(0);
    }

    [Fact]
    public async Task Lease_ToAnAgentWithoutTheCapability_IsNotSupported_AndSendsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote");

        using var open = await Within(app.PostAsync(Url, new { leaseId = Guid.NewGuid(), active = true }));
        using var close = await Within(app.PostAsync(Url, new { leaseId = Guid.NewGuid(), active = false }));

        foreach (var response in new[] { open, close })
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var body = await TvApp.JsonAsync(response);
            body.GetProperty("supported").GetBoolean().Should().BeFalse();
            body.GetProperty("seconds").GetInt32().Should().Be(0);
        }

        await AssertNothingElseWasSentAsync(app, agent);
    }

    [Fact]
    public async Task Lease_WithTheAgentOffline_FailsLikeTheRequestWhenOpening_AndIsQuietWhenClosing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        app.PassReconnectGrace();

        using var open = await app.PostAsync(Url, new { leaseId = Guid.NewGuid(), active = true });
        using var close = await app.PostAsync(Url, new { leaseId = Guid.NewGuid(), active = false });
        using var request = await app.PostAsync("/api/v1/tv/permission/request");

        open.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        request.StatusCode.Should().Be(open.StatusCode);
        (await TvApp.JsonAsync(open)).GetProperty("type").GetString().Should().EndWith("agent-offline");
        close.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        (await db.CommandAudit.Where(row => row.Command.Contains("lease")).CountAsync(Ct)).Should().Be(0);
    }

    [Fact]
    public async Task Lease_WithoutARealId_IsRefused()
    {
        var leaseId = Guid.Empty;
        await using var app = await TvApp.StartAsync(postgres);

        using var response = await app.PostAsync(Url, new { leaseId, active = true });
        using var empty = await app.PostAsync(Url);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        empty.StatusCode.Should().BeOneOf(HttpStatusCode.BadRequest, HttpStatusCode.UnsupportedMediaType);
    }

    [Fact]
    public async Task Lease_IsOpenToWhoControlsOrLaunches_AndRefusedToTheRest()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.permission.lease.v1");
        var controller = await app.NewHouseGuestAsync("Controla", ["module:tv", "tv:control"], 71);
        var launcher = await app.NewHouseGuestAsync("Abre apps", ["module:tv", "tv:launch"], 72);
        var viewer = await app.NewHouseGuestAsync("So olha", ["module:tv"], 73);
        var power = await app.NewHouseGuestAsync("Desliga", ["module:tv", "tv:power"], 74);
        var body = new { leaseId = Guid.NewGuid(), active = true };

        using var anonymous = await app.PostAsync(Url, body, bearer: null);
        using var viewerResponse = await app.PostAsync(Url, body, bearer: viewer.Login.AccessToken);
        using var powerResponse = await app.PostAsync(Url, body, bearer: power.Login.AccessToken);
        using var controllerResponse = await Within(app.PostAsync(Url, body, bearer: controller.Login.AccessToken));
        using var launcherResponse = await Within(app.PostAsync(Url, body, bearer: launcher.Login.AccessToken));

        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        viewerResponse.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        powerResponse.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        controllerResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        launcherResponse.StatusCode.Should().Be(HttpStatusCode.OK);
        // Só os dois avisos permitidos chegaram ao agente.
        for (var i = 0; i < 2; i++)
        {
            (await TvApp.NextCommandAsync(agent)).GetProperty("type").GetString().Should().Be("tv.permission.lease.v1");
        }

        await AssertNothingElseWasSentAsync(app, agent);
    }

    [Fact]
    public async Task Lease_ForATvTheCallerCannotSee_IsNotFound_AndSendsNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.permission.lease.v1");
        var guest = await app.NewHouseGuestAsync("Sem filiacao", ["module:tv", "tv:control"], 75);

        using var response = await Within(app.PostAsync(
            $"{Url}?tvId={Guid.NewGuid()}", new { leaseId = Guid.NewGuid(), active = true }, bearer: guest.Login.AccessToken));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await AssertNothingElseWasSentAsync(app, agent);
    }

    [Theory]
    [InlineData("/api/v1/tv/permission/request")]
    [InlineData("/api/v1/tv/pair")]
    public async Task AnAgentThatRequiresTheWaitingScreen_ReachesThePageAsAClearAgentError(string path)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.permission.v1", "tv.pair.v1");

        var request = app.PostAsync(path, new { });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("permission_screen_required"));

        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var problem = await TvApp.JsonAsync(response);
        problem.GetProperty("agentError").GetString().Should().Be("permission_screen_required");
        problem.GetProperty("detail").GetString().Should().Contain("Abra de novo o UniOver no celular");
    }

    [Fact]
    public async Task AnotherAgentRefusal_KeepsItsCode_WithoutTheScreenDetail()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await AnnounceAsync(app, agent, "tv.remote", "tv.permission.v1");

        var request = app.PostAsync("/api/v1/tv/permission/request");
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("tv_unreachable"));

        using var response = await Within(request);
        var problem = await TvApp.JsonAsync(response);
        problem.GetProperty("agentError").GetString().Should().Be("tv_unreachable");
        problem.TryGetProperty("detail", out JsonElement detail).Should().BeFalse($"o detalhe seria {detail}");
    }
}
