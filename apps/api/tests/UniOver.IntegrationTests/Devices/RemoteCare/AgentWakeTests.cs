using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// Waking a PC through another one (ADR 0027): the address comes in the <c>hello</c>, is kept for when the PC is off and only ever
/// goes to a connected PC of the same account, at the administrator's request.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class AgentWakeTests(PostgresFixture postgres)
{
    private const string Mac = "3c:7c:3f:1a:2b:4d";
    private const string Wake = "net.wake.v1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string Url(Guid id) => $"/api/v1/devices/agents/{id}/wake";

    private static Task<HttpResponseMessage> WakeAsync(TransportApp app, Guid target, Guid helper, string? bearer = null) =>
        app.App.SendAsync(HttpMethod.Post, Url(target), new { helperId = helper }, bearer ?? app.Login.AccessToken);

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, PairedAgent pc, string? mac = null, params string[] capabilities)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, pc.Slug, pc.Token);
        await HelloAsync(agent, mac, capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug)?.AgentVersion is not null, "hello");
        return agent;
    }

    private static Task HelloAsync(FakeAgent agent, string? mac, params string[] capabilities)
    {
        var hello = new JsonObject
        {
            ["agentVersion"] = "1.0.0",
            ["capabilities"] = new JsonArray([.. capabilities.Select(c => (JsonNode)JsonValue.Create(c)!)]),
        };
        if (mac is not null)
        {
            hello["wakeMac"] = mac;
        }

        return agent.SendTextAsync(agent.Envelope("agent.hello.v1", hello));
    }

    private static async Task<string?> StoredAsync(TransportApp app, Guid id)
    {
        await using var db = app.App.Db();
        return (await db.Agents.AsNoTracking().SingleAsync(a => a.Id == id, Ct)).WakeMac;
    }

    private static async Task StoreAsync(TransportApp app, Guid id)
    {
        await using var db = app.App.Db();
        await db.Agents.Where(a => a.Id == id).ExecuteUpdateAsync(set => set.SetProperty(a => a.WakeMac, Mac), Ct);
    }

    private static async Task<int> AuditedAsync(TransportApp app, string eventName, Guid target)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.CountAsync(a => a.Event == eventName && a.AgentId == target && a.UserId != null, Ct);
    }

    private static async Task ShouldBeAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        response.StatusCode.Should().Be(status);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/" + type);
    }

    [Fact]
    public async Task Wake_AsksTheOtherPc_Audits_AndNeverShowsTheAddress()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var helper = await app.PairAnotherAsync("PC da sala");
        await using (await ConnectAsync(app, app.Agent, Mac))
        {
            await TransportApp.WaitUntilAsync(async () => await StoredAsync(app, app.Agent.Id) == Mac, "stored address");
        }

        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug) is { Connected: false }, "sleeping PC");
        await using var agent = await ConnectAsync(app, helper, null, Wake);

        var http = WakeAsync(app, app.Agent.Id, helper.Id);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        using var response = await http.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("type").GetString().Should().Be(Wake);
        command.GetProperty("target").GetString().Should().Be($"agent:{helper.Slug}");
        command.GetProperty("body").GetProperty("mac").GetString().Should().Be(Mac);
        (await AuditedAsync(app, "pc_wake", app.Agent.Id)).Should().Be(1);

        using var list = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        using var own = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents/own", bearer: app.Login.AccessToken);
        (await list.Content.ReadAsStringAsync(Ct) + await own.Content.ReadAsStringAsync(Ct))
            .Should().Contain(app.Agent.Slug).And.NotContainEquivalentOf(Mac);
        app.App.Logs.Lines.Should().NotContain(l => l.Contains(Mac, StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task Wake_WhenTheOtherPcFails_Returns502WithItsCode_AndAuditsTheFailure()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var helper = await app.PairAnotherAsync("PC da sala");
        await StoreAsync(app, app.Agent.Id);
        await using var agent = await ConnectAsync(app, helper, null, Wake);

        var http = WakeAsync(app, app.Agent.Id, helper.Id);
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1",
            new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "no_local_network", ["message"] = "sem rede" } },
            command.GetProperty("id").GetGuid()));
        using var response = await http.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        (await DevicesApp.JsonAsync(response)).GetProperty("agentError").GetString().Should().Be("no_local_network");
        (await AuditedAsync(app, "pc_wake_failed", app.Agent.Id)).Should().Be(1);
        (await AuditedAsync(app, "pc_wake", app.Agent.Id)).Should().Be(0);
    }

    [Fact]
    public async Task Wake_IsRefusedForAnyoneButTheAdministrator()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var helper = await app.PairAnotherAsync("PC da sala");
        await StoreAsync(app, app.Agent.Id);
        var guest = await app.App.NewGuestAsync(AccessPermissions.Grantable, "Alice");

        using var asGuest = await WakeAsync(app, app.Agent.Id, helper.Id, guest.Login.AccessToken);
        using var anonymous = await app.App.SendAsync(HttpMethod.Post, Url(app.Agent.Id), new { helperId = helper.Id });

        asGuest.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await AuditedAsync(app, "pc_wake", app.Agent.Id)).Should().Be(0);
    }

    [Fact]
    public async Task Wake_NeverGoesThroughThePcOfAnotherAccount()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await StoreAsync(app, app.Agent.Id);
        var guest = await app.App.NewGuestAsync(AccessPermissions.Grantable, "Alice");
        var started = await app.App.StartAsync("PC de Alice");
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode });
        var id = (await DevicesApp.JsonAsync(approved)).GetProperty("id").GetGuid();
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var other = new PairedAgent(
            id, credentials.GetProperty("agentId").GetString()!, credentials.GetProperty("deviceToken").GetString()!);
        await using var agent = await ConnectAsync(app, other, null, Wake);

        using var response = await WakeAsync(app, app.Agent.Id, other.Id);

        await ShouldBeAsync(response, HttpStatusCode.Conflict, "wake-other-account");
    }

    [Fact]
    public async Task Wake_RefusesWhatCannotWork()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var helper = await app.PairAnotherAsync("PC da sala");

        using (var noAddress = await WakeAsync(app, app.Agent.Id, helper.Id))
        {
            await ShouldBeAsync(noAddress, HttpStatusCode.Conflict, "wake-address-missing");
        }

        await StoreAsync(app, app.Agent.Id);
        using (var offline = await WakeAsync(app, app.Agent.Id, helper.Id))
        {
            await ShouldBeAsync(offline, HttpStatusCode.ServiceUnavailable, "agent-offline");
        }

        using (var itself = await WakeAsync(app, app.Agent.Id, app.Agent.Id))
        using (var unknownPc = await WakeAsync(app, Guid.NewGuid(), helper.Id))
        using (var unknownHelper = await WakeAsync(app, app.Agent.Id, Guid.NewGuid()))
        {
            itself.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            unknownPc.StatusCode.Should().Be(HttpStatusCode.NotFound);
            unknownHelper.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await using var old = await ConnectAsync(app, helper);
        using (var outdated = await WakeAsync(app, app.Agent.Id, helper.Id))
        {
            await ShouldBeAsync(outdated, HttpStatusCode.Conflict, "agent-outdated");
        }

        await using var awake = await ConnectAsync(app, app.Agent);
        using var online = await WakeAsync(app, app.Agent.Id, helper.Id);
        await ShouldBeAsync(online, HttpStatusCode.Conflict, "already-online");
        (await AuditedAsync(app, "pc_wake_failed", app.Agent.Id)).Should().Be(0, "nothing was sent");
    }

    [Fact]
    public async Task Wake_AfterTenRequestsInTheHour_Returns429()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var helper = await app.PairAnotherAsync("PC da sala");
        for (var i = 0; i < 10; i++)
        {
            using var response = await WakeAsync(app, app.Agent.Id, helper.Id);
            response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        using var limited = await WakeAsync(app, app.Agent.Id, helper.Id);

        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        limited.Headers.RetryAfter!.Delta.Should().BeGreaterThan(TimeSpan.FromMinutes(5), "the window is one hour");
    }
}
