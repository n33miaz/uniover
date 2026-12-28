using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcControlTests
{
    // ---- permissão ----

    [Fact]
    public async Task AGuestWithoutTheModulePermission_Gets403_AndAnonymousGets401()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectPcAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow());
        var onlyTraining = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:training"]);

        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);
        using var power = await PostAsync(app, "power", new { action = "LOCK" }, onlyTraining.Login.AccessToken);
        using var anonymous = await app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/pointer", new { dx = 1, dy = 1 });

        status.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        power.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task AGuestWithTheModulePermissionButNoPcOfHisOwn_ReachesNoPc_NotEvenTheHouseOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectPcAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:pc"]);

        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);
        using var media = await PostAsync(app, "media", new { action = "PLAY_PAUSE" }, guest.Login.AccessToken);
        using var pointer = await PostAsync(app, "pointer", new { dx = 5, dy = 5 }, guest.Login.AccessToken);
        using var power = await PostAsync(app, "power", new { action = "LOCK" }, guest.Login.AccessToken);

        status.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await DevicesApp.JsonAsync(status);
        body.GetProperty("available").GetBoolean().Should().BeFalse("o PC da casa não é dele");
        body.GetProperty("apps").GetArrayLength().Should().Be(0);
        media.StatusCode.Should().Be(HttpStatusCode.Conflict);
        pointer.StatusCode.Should().Be(HttpStatusCode.Conflict);
        power.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(media)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_"), Ct)).Should().Be(0);
    }

    /// <summary>Pareia um PC para a convidada, pela aprovação dela mesma, e o conecta já com o controle do PC ligado.</summary>
    internal static async Task<(FakeAgent Agent, string Slug, GuestSession Guest)> GuestWithOwnPcAsync(
        TransportApp app, string label, bool connected = true)
    {
        var guest = await app.App.NewGuestAsync(["module:tv", "module:pc"], label);
        await app.App.ConfirmWithPasswordAsync(guest);
        var started = await app.App.StartAsync($"PC de {label}");
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode, tvName = $"TV de {label}" });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var slug = credentials.GetProperty("agentId").GetString()!;
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, credentials.GetProperty("deviceToken").GetString()!);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.AgentVersion is not null, $"hello do PC de {label}");
        if (!connected)
        {
            await agent.DisposeAsync();
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.Connected == false, "queda registrada");
        }

        return (agent, slug, guest);
    }

    /// <summary>O convidado não tem passkey: no próprio PC, desligar segue só com a confirmação da folha.</summary>
    [Fact]
    public async Task AGuestShutsDownHisOwnPc_WithoutPasskey()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (pc, _, guest) = await GuestWithOwnPcAsync(app, "Alice");
        await using var agent = pc;

        var http = PostAsync(app, "power", new { action = "SHUTDOWN", confirm = true }, guest.Login.AccessToken);
        var command = await AnswerAsync(agent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("SHUTDOWN");
    }

    // ---- qual PC ----

    /// <summary>Cada pessoa só comanda o PC que ela mesma pareou: a convidada A não alcança o de B nem o do dono, e o dono não alcança os delas.</summary>
    [Fact]
    public async Task EachPersonOnlyDrivesHerOwnPc_NobodyReachesAnotherPersonsPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectPcAsync(app);
        var (alice, aliceSlug, aliceGuest) = await GuestWithOwnPcAsync(app, "Alice");
        await using var aliceAgent = alice;
        var (bruno, brunoSlug, brunoGuest) = await GuestWithOwnPcAsync(app, "Bruno");
        await using var brunoAgent = bruno;

        var aliceCall = PostAsync(app, "media", new { action = "PLAY_PAUSE" }, aliceGuest.Login.AccessToken);
        var aliceCommand = await AnswerAsync(aliceAgent);
        using var aliceResponse = await Within(aliceCall);
        var brunoCall = PostAsync(app, "key", new { key = "ENTER" }, brunoGuest.Login.AccessToken);
        var brunoCommand = await AnswerAsync(brunoAgent);
        using var brunoResponse = await Within(brunoCall);
        var ownerCall = PostAsync(app, "media", new { action = "MUTE" });
        var ownerCommand = await AnswerAsync(house);
        using var ownerResponse = await Within(ownerCall);

        new[] { aliceResponse, brunoResponse, ownerResponse }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NoContent);
        aliceCommand.GetProperty("target").GetString().Should().Be($"agent:{aliceSlug}");
        brunoCommand.GetProperty("target").GetString().Should().Be($"agent:{brunoSlug}");
        ownerCommand.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
    }

    [Fact]
    public async Task TheOwnerWithoutAPcOfHisOwn_NeverReachesAGuestsPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        // O PC do dono está conectado mas sem o controle do PC ligado: só o da convidada o tem.
        await using var house = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");
        var (alice, _, _) = await GuestWithOwnPcAsync(app, "Alice");
        await using var aliceAgent = alice;

        using var key = await PostAsync(app, "key", new { key = "ENTER" });
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);

        key.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(status)).GetProperty("available").GetBoolean().Should().BeFalse();
    }

    /// <summary>
    /// A segunda pessoa da casa abre o app com o celular na mesma rede do PC de outra conta. O PC continua fora do alcance dela
    /// (não é dela e ninguém o liberou), mas a resposta não é um "nenhum PC" mudo: o estado diz que há um PC da casa nesta rede, com o
    /// nome, para a tela explicar o próximo passo. Em outra rede nada é revelado.
    /// </summary>
    [Fact]
    public async Task ASecondPersonOnTheSameNetworkAsAnotherAccountsPc_IsToldThePcIsNearby_ButCannotDriveIt()
    {
        const string homeIp = "198.51.100.7";
        // Como em produção: a borda repassa o endereço público de cada um.
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { ForwardedHeaders = true });
        await using var house = await FakeAgent.ConnectAsync(app.Server, app.Agent.Slug, app.Agent.Token, forwardedFor: homeIp);
        await house.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello do PC da casa");
        var alice = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Alice", ["module:pc"]);
        string pcName;
        await using (var db = app.App.Db())
        {
            pcName = (await db.Agents.SingleAsync(a => a.Slug == app.Agent.Slug, Ct)).Name;
        }

        using var near = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: alice.Login.AccessToken, forwardedFor: homeIp);
        using var away = await app.App.SendAsync(
            HttpMethod.Get, "/api/v1/pc/status", bearer: alice.Login.AccessToken, forwardedFor: "203.0.113.9");
        using var key = await PostAsync(app, "key", new { key = "ENTER" }, alice.Login.AccessToken);

        var nearBody = await DevicesApp.JsonAsync(near);
        nearBody.GetProperty("available").GetBoolean().Should().BeFalse("o PC não é dela e ninguém o liberou");
        nearBody.TryGetProperty("nearby", out var nearby).Should().BeTrue("o celular está na rede do PC: dizer nada é o defeito");
        nearby.GetArrayLength().Should().Be(1);
        nearby[0].GetProperty("name").GetString().Should().Be(pcName);
        var awayBody = await DevicesApp.JsonAsync(away);
        (awayBody.TryGetProperty("nearby", out var far) && far.ValueKind == JsonValueKind.Array && far.GetArrayLength() > 0)
            .Should().BeFalse("em outra rede o PC de outra conta nunca aparece");
        key.StatusCode.Should().Be(HttpStatusCode.Conflict, "saber que o PC existe não libera o controle");
    }

    /// <summary>Com o PC dela desligado a resposta é "desconectado": nada vai ao PC da casa, conectado.</summary>
    [Fact]
    public async Task WhenHerOwnPcIsOff_TheAnswerIs503_AndTheHousePcReceivesNothing()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectPcAsync(app);
        var (own, _, guest) = await GuestWithOwnPcAsync(app, "Raphael", connected: false);
        await using var ownAgent = own;

        using var offline = await PostAsync(app, "media", new { action = "PLAY_PAUSE" }, guest.Login.AccessToken);
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);

        offline.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var body = await DevicesApp.JsonAsync(status);
        body.GetProperty("available").GetBoolean().Should().BeTrue();
        body.GetProperty("online").GetBoolean().Should().BeFalse();

        // O dono, que pareou o PC da casa, segue mandando nele.
        var mine = PostAsync(app, "media", new { action = "MUTE" });
        var houseCommand = await AnswerAsync(house);
        using var ok = await Within(mine);
        ok.StatusCode.Should().Be(HttpStatusCode.NoContent);
        houseCommand.GetProperty("target").GetString().Should().Be($"agent:{app.Agent.Slug}");
    }

    [Fact]
    public async Task AmongSeveralPcsOfTheSamePerson_TheConnectedOneWins()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await ConnectPcAsync(app);
        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        var second = await app.PairAnotherAsync("Segundo PC");
        await using var secondAgent = await FakeAgent.ConnectAsync(app.Server, second.Slug, second.Token);
        await secondAgent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", "transport.keepalive.v1", Capability);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(second.Slug)?.AgentVersion is not null, "hello do segundo PC");

        var http = PostAsync(app, "key", new { key = "ENTER" });
        var command = await AnswerAsync(secondAgent);
        using var response = await Within(http);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        command.GetProperty("target").GetString().Should().Be($"agent:{second.Slug}");
    }
}
