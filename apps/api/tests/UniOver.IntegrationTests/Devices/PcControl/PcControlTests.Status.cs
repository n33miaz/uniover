using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcControlTests
{
    // ---- estado ----

    [Fact]
    public async Task Status_WithNoPcAgent_SaysNotAvailable()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("available").GetBoolean().Should().BeFalse();
        body.GetProperty("online").GetBoolean().Should().BeFalse();
        body.GetProperty("apps").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public async Task Status_WithAPcAgent_ListsOnlyTheIdsAndNamesOfItsFavorites()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        await agent.SendTextAsync(agent.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(new JsonObject { ["id"] = "navegador", ["label"] = "Navegador" }),
            ["at"] = "2026-11-01T14:00:00Z",
        }));
        await TransportApp.WaitUntilAsync(async () => await StatusAppsAsync(app) == 1, "favoritos recebidos");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("available").GetBoolean().Should().BeTrue();
        body.GetProperty("online").GetBoolean().Should().BeTrue();
        body.GetProperty("apps")[0].EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("id", "label");
    }

    [Fact]
    public async Task Status_CarriesTheNameOfThePc_AndTheListForTheSwitcher()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        var name = body.GetProperty("name").GetString();
        name.Should().NotBeNullOrWhiteSpace();
        var pc = body.GetProperty("pcs").EnumerateArray().Should().ContainSingle().Subject;
        pc.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo("agentId", "name", "online", "current", "shared", "ownerName", "scopes", "until");
        pc.GetProperty("name").GetString().Should().Be(name);
        pc.GetProperty("online").GetBoolean().Should().BeTrue();
        pc.GetProperty("current").GetBoolean().Should().BeTrue();
    }

    private static async Task<int> StatusAppsAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("apps").GetArrayLength();
    }

    [Fact]
    public async Task Status_OfAPcThatWentOffline_IsStillAvailableButNotOnline()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectPcAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("available").GetBoolean().Should().BeTrue();
        body.GetProperty("online").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task Status_ListsTheOptionalPcCapabilitiesTheAgentDeclared_AndNeverTheBaseOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, KeyV2);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("capabilities").EnumerateArray().Select(c => c.GetString()).Should().Equal(KeyV2);
    }

    [Theory]
    [InlineData("Windows 11 (10.0.26200)", "windows")]
    [InlineData("Darwin 24.0.0", "macos")]
    [InlineData("Linux 6.12.0", "linux")]
    public async Task Status_ReportsOnlyTheSystemFamilyFromHello(string os, string family)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await app.ConnectAsync();
        await agent.SendTextAsync(agent.Envelope("agent.hello.v1", new System.Text.Json.Nodes.JsonObject
        {
            ["agentVersion"] = "0.1.0",
            ["capabilities"] = new System.Text.Json.Nodes.JsonArray(Capability),
            ["os"] = os,
        }));
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.Host?.Os == os, "sistema recebido no hello");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var body = await DevicesApp.JsonAsync(response);

        body.GetProperty("system").GetString().Should().Be(family);
    }


    [Fact]
    public async Task Status_HasNoVolume_UntilTheAgentAnnouncesIt_AndThenShowsTheLastOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);

        using var before = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        (await DevicesApp.JsonAsync(before)).GetProperty("volume").ValueKind.Should().Be(JsonValueKind.Null, "sem leitura nada se afirma");

        await AnnounceVolumeAsync(agent, 40, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is not null, "volume recebido");
        (await VolumeOfStatusAsync(app))!.Value.Should().Be((40, false));

        await AnnounceVolumeAsync(agent, 65, true);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is (65, true), "volume novo recebido");
    }

    [Fact]
    public async Task Status_NeverShowsAVolumeOfAnAgentThatIsOffline()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);
        await AnnounceVolumeAsync(agent, 40, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is not null, "volume recebido");

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => !await StatusOnlineAsync(app), "agente desconectado");

        (await VolumeOfStatusAsync(app)).Should().BeNull("o nível de antes da queda não é leitura de agora");
    }

    [Fact]
    public async Task Status_NeverShowsTheVolumeOfAPreviousSession_UntilTheReconnectedAgentAnnouncesAgain()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);
        await AnnounceVolumeAsync(first, 20, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is (20, false), "volume da primeira sessão");

        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => !await StatusOnlineAsync(app), "agente desconectado");

        await using var second = await ConnectAsync(app, "transport.keepalive.v1", Capability, Volume);
        await TransportApp.WaitUntilAsync(async () => await StatusOnlineAsync(app), "agente de volta");
        (await VolumeOfStatusAsync(app)).Should().BeNull("o 20 era da sessão anterior: o PC pode ter mudado de volume enquanto caiu");

        await AnnounceVolumeAsync(second, 80, false);
        await TransportApp.WaitUntilAsync(async () => await VolumeOfStatusAsync(app) is (80, false), "volume da sessão nova");
    }

    [Fact]
    public async Task Status_OfAnAgentFromBeforeTheV2_HasNoCapabilities()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        (await DevicesApp.JsonAsync(response)).GetProperty("capabilities").GetArrayLength().Should().Be(0);
    }
}
