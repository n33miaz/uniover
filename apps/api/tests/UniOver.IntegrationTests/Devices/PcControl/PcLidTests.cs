using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>A escolha da tampa do notebook (<c>/api/v1/pc/power/lid</c>): ler, trocar, e o que é recusado sem chegar ao PC.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcLidTests(PostgresFixture postgres)
{
    private const string Route = "/api/v1/pc/power/lid";
    private const string Lid = "pc.power.lid.v1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", ["transport.keepalive.v1", "pc.control.v1", .. capabilities]);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    private static Task<HttpResponseMessage> ReadAsync(TransportApp app) =>
        app.App.SendAsync(HttpMethod.Get, Route, bearer: app.Login.AccessToken);

    private static Task<HttpResponseMessage> ChangeAsync(TransportApp app, object body) =>
        app.App.SendAsync(HttpMethod.Post, Route, body, app.Login.AccessToken);

    /// <summary>O agente simulado manda o que vale agora (se <paramref name="state"/> veio) e depois o resultado.</summary>
    private static async Task<JsonElement> AnswerAsync(FakeAgent agent, (string Ac, string Dc)? state, string? error = null)
    {
        var command = (await Within(agent.ReceiveAsync()))!.Value;
        var id = command.GetProperty("id").GetGuid();
        if (state is { } now)
        {
            await agent.SendTextAsync(agent.Envelope(
                "pc.power.lid.state.v1", new JsonObject { ["ac"] = now.Ac, ["dc"] = now.Dc, ["at"] = "2026-11-14T12:00:00Z" }, id));
        }

        var result = error is null
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = error, ["message"] = "texto livre do agente" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, id));
        return command;
    }

    private static async Task<int> TrailAsync(TransportApp app, string action)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.CountAsync(a => a.Event == action, Ct);
    }

    [Fact]
    public async Task Read_ReturnsWhatThePcSaid_WithoutCacheOrAudit()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Lid);

        var http = ReadAsync(app);
        var command = await AnswerAsync(agent, ("shutdown", "sleep"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("type").GetString().Should().Be(Lid);
        command.GetProperty("body").EnumerateObject().Should().BeEmpty("ler não troca nada");
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("ac").GetString().Should().Be("shutdown");
        body.GetProperty("dc").GetString().Should().Be("sleep");
        (await TrailAsync(app, "pc_lid_changed")).Should().Be(0);
        app.App.Services.GetRequiredService<PcLidInbox>().Count.Should().Be(0);
    }

    [Fact]
    public async Task Change_SendsOnlyTheChosenSide_ReturnsWhatIsValidNow_AndIsAudited()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Lid);

        var http = ChangeAsync(app, new { dc = "nothing" });
        var command = await AnswerAsync(agent, ("sleep", "nothing"));
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("body").GetRawText().Should().Be("{\"dc\":\"nothing\"}");
        (await DevicesApp.JsonAsync(response)).GetProperty("dc").GetString().Should().Be("nothing");
        await using var db = app.App.Db();
        var line = await db.PairingAudit.SingleAsync(a => a.Event == "pc_lid_changed", Ct);
        line.AgentId.Should().Be(app.Agent.Id);
        line.UserId.Should().NotBeNull();
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("""{"ac":"shutdown"}""")]
    [InlineData("""{"ac":"sleep","dc":"screen_off"}""")]
    public async Task Change_OutsideTheChoices_Returns400_AndNothingIsSent(string body)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Lid);

        using var refused = await Within(ChangeAsync(app, JsonNode.Parse(body)!));

        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        // O próximo comando que chega ao PC é o da leitura: o recusado nunca saiu.
        var http = ReadAsync(app);
        (await AnswerAsync(agent, ("sleep", "sleep"))).GetProperty("body").EnumerateObject().Should().BeEmpty();
        using var read = await Within(http);
        read.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task ChangeThatWindowsRefused_Returns502WithTheCode_AndIsAuditedAsAFailure()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Lid);

        var http = ChangeAsync(app, new { ac = "sleep" });
        await AnswerAsync(agent, null, "lid_not_applied");
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("agentError").GetString().Should().Be("lid_not_applied");
        body.GetRawText().Should().NotContain("texto livre do agente");
        (await TrailAsync(app, "pc_lid_changed")).Should().Be(0);
        (await TrailAsync(app, "pc_lid_change_failed")).Should().Be(1);
    }

    [Fact]
    public async Task AnAnswerWithoutTheChoice_IsAFailure_NotAGuess()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, Lid);

        var http = ReadAsync(app);
        await AnswerAsync(agent, null);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
    }

    [Fact]
    public async Task APcWithoutALid_OrAnOlderAgent_Returns409_AndNothingIsSent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app);
        app.App.Time.Advance(PcControlHandler.CapabilitySettle + TimeSpan.FromSeconds(1));

        foreach (var request in new[] { ReadAsync(app), ChangeAsync(app, new { ac = "sleep" }) })
        {
            using var response = await Within(request);
            response.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-key-unsupported");
        }
    }

    [Fact]
    public async Task WithoutALogin_BothRoutesReturn401()
    {
        await using var app = await TransportApp.StartAsync(postgres);

        using var read = await app.App.SendAsync(HttpMethod.Get, Route);
        using var change = await app.App.SendAsync(HttpMethod.Post, Route, new { ac = "sleep" });

        read.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        change.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }
}
