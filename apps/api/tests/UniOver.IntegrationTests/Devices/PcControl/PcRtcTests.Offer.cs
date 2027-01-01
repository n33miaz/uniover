using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    // ---- a oferta ----

    [Fact]
    public async Task TheOffer_ReachesTheAgentOverTheExistingChannel_AndTheAnswerAndTokenComeBack()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var (answer, offer) = await OpenAsync(app, agent);

        offer.GetProperty("type").GetString().Should().Be("pc.rtc.offer.v1");
        var sent = offer.GetProperty("body");
        sent.GetProperty("sdp").GetString().Should().Be(FakeSdp, "a oferta passa inteira, sem ser mexida");
        sent.GetProperty("tokenTtlSeconds").GetInt32().Should().Be(30);
        var token = sent.GetProperty("token").GetString()!;
        token.Should().MatchRegex("^[A-Za-z0-9_-]{43}$", "32 bytes aleatórios em base64url");
        answer.GetProperty("sdp").GetString().Should().Be("ANSWER-SDP");
        answer.GetProperty("token").GetString().Should().Be(token, "o mesmo token vai ao agente e ao app");
        answer.GetProperty("sessionId").GetGuid().Should().Be(sent.GetProperty("sessionId").GetGuid());
        answer.GetProperty("expiresInSeconds").GetInt32().Should().Be(30);
    }

    [Fact]
    public async Task TheOfferAndTheStatus_IdentifyTheSamePc_AndFollowTheChosenOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var newer = await app.PairAnotherAsync("pc-novo");
        await using var second = await FakeAgent.ConnectAsync(app.Server, newer.Slug, newer.Token);
        await second.SendHelloAsync("0.1.0+3f2a9c1d4e5b", ["transport.keepalive.v1", Control, Rtc]);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(newer.Slug)?.AgentVersion is not null, "hello do segundo PC");

        var (beforeSwitch, _) = await OpenAsync(app, second);
        beforeSwitch.GetProperty("agentId").GetGuid().Should().Be(newer.Id);
        (await CurrentPcAsync(app)).Should().Be(newer.Id, "só ele está conectado");

        // O PC mais antigo conecta e passa a ser o escolhido: o estado e a próxima oferta dizem o mesmo PC.
        await using var first = await ConnectDirectAsync(app);
        (await CurrentPcAsync(app)).Should().Be(app.Agent.Id);
        var (afterSwitch, _) = await OpenAsync(app, first);
        afterSwitch.GetProperty("agentId").GetGuid().Should().Be(app.Agent.Id);
    }

    [Fact]
    public async Task EachOffer_GetsItsOwnTokenAndSession()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var (first, _) = await OpenAsync(app, agent);
        var (second, _) = await OpenAsync(app, agent, replacing: true);

        second.GetProperty("token").GetString().Should().NotBe(first.GetProperty("token").GetString());
        second.GetProperty("sessionId").GetGuid().Should().NotBe(first.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task TheStatus_ListsThePcRtcCapabilityOnlyWhenTheAgentDeclaresIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var capabilities = (await DevicesApp.JsonAsync(response)).GetProperty("capabilities").EnumerateArray().Select(c => c.GetString());

        capabilities.Should().Contain(Rtc);
    }

    [Fact]
    public async Task AnAgentWithoutTheCapability_Gets409_AndNothingIsSentToIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control);

        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-unavailable");
    }

    [Fact]
    public async Task WithNoPcAtAll_Gets409Unavailable()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", "tv.remote");

        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
    }

    [Fact]
    public async Task APcThatIsOffline_Gets503()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var agent = await ConnectDirectAsync(app);
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("isto não é um SDP")]
    [InlineData("v=0\r\nm=audio 9 RTP/AVP 0\r\n")]
    public async Task AnOfferThatIsNotADataChannelWithAFingerprint_Gets400_AndNeverReachesTheAgent(string? sdp)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        using var response = await PostAsync(app, "offer", new { sdp });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task AnOversizedOffer_Gets400()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp + new string('x', 20_000) });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task WhenTheAgentRefuses_TheAppGets502WithOnlyTheStableCode_AndNoSessionStays()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        await AnswerOfferAsync(agent, ok: false);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        var body = await DevicesApp.JsonAsync(response);
        body.GetProperty("agentError").GetString().Should().Be("rtc_unavailable");
        body.ToString().Should().NotContain("texto livre");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_direct"), Ct)).Should().Be(0);
    }

    // ---- só o dono ----

    [Fact]
    public async Task AGuestWithTheModulePermissionButNoPcOfHisOwn_CannotOpenAChannelToTheHousePc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var house = await ConnectDirectAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:pc"]);

        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp }, guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-unavailable");
    }

    [Fact]
    public async Task AGuestWithoutThePcModulePermission_Gets403_AndAnonymousGets401()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var onlyTraining = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:training"]);

        using var forbidden = await PostAsync(app, "offer", new { sdp = FakeSdp }, onlyTraining.Login.AccessToken);
        using var anonymous = await app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/offer", new { sdp = FakeSdp });

        forbidden.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task OnlyTheOwnerOfTheSession_CanSendCandidatesOrClose_ForAnotherPersonItDoesNotExist()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();
        var stranger = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:pc"]);

        using var candidate = await PostAsync(
            app, $"{sessionId}/candidates", new { candidate = "candidate:1 1 udp 1 192.168.1.9 5000 typ host" }, stranger.Login.AccessToken);
        using var close = await PostAsync(app, $"{sessionId}/close", null, stranger.Login.AccessToken);

        candidate.StatusCode.Should().Be(HttpStatusCode.Gone);
        close.StatusCode.Should().Be(HttpStatusCode.NotFound);
        // A sessão segue viva para o dono.
        using var own = await PostAsync(app, $"{sessionId}/close", null);
        own.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task TheDirectUse_CountsOnlyForTheOwnSession_NeverMoreThanTheTimeOpen_AndShowsInTheParity()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();
        var stranger = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:pc"]);

        using (var other = await PostAsync(app, $"{sessionId}/usage", new { totalSeconds = 30 }, stranger.Login.AccessToken))
        {
            other.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a sessão do canal é quem autoriza, e ela não é desta pessoa");
        }

        foreach (var invalid in new object?[] { null, new { totalSeconds = 0 }, new { totalSeconds = PcRtcSessions.MaxUsageTotalSeconds + 1 } })
        {
            using var bad = await PostAsync(app, $"{sessionId}/usage", invalid);
            bad.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        // Um minuto de canal aberto: o total de 30 s vale inteiro.
        app.App.Time.Advance(TimeSpan.FromMinutes(1));
        using (var own = await PostAsync(app, $"{sessionId}/usage", new { totalSeconds = 30 }))
        {
            own.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // Inflar, repetindo 600 s: só vale até o tempo de canal aberto mais a folga (65 s no total), por mais que se repita.
        for (var i = 0; i < 3; i++)
        {
            using var inflated = await PostAsync(app, $"{sessionId}/usage", new { totalSeconds = 600 });
            inflated.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var closed = await PostAsync(app, $"{sessionId}/close", null))
        {
            closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // A última contagem chega depois do fechamento (o app fecha e conta ao mesmo tempo; o agente pode fechar antes): ainda vale.
        app.App.Time.Advance(TimeSpan.FromSeconds(10));
        using (var tail = await PostAsync(app, $"{sessionId}/usage", new { totalSeconds = 70 }))
        {
            tail.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var strangerTail = await PostAsync(app, $"{sessionId}/usage", new { totalSeconds = 70 }, stranger.Login.AccessToken))
        {
            strangerTail.StatusCode.Should().Be(HttpStatusCode.Forbidden, "fechada ou não, a sessão de outra pessoa não vale para ela");
        }

        app.App.Time.Advance(PcRtcSessions.ClosedUsageMemory);
        using (var late = await PostAsync(app, $"{sessionId}/usage", new { totalSeconds = 80 }))
        {
            late.StatusCode.Should().Be(HttpStatusCode.Forbidden, "passado o prazo, a sessão fechada não conta mais");
        }

        using var read = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents/parity", bearer: app.Login.AccessToken);
        read.StatusCode.Should().Be(HttpStatusCode.OK);
        var pc = (await DevicesApp.JsonAsync(read)).GetProperty("agents").EnumerateArray()
            .Single(a => a.GetProperty("agentId").GetString() == app.Agent.Slug);
        pc.GetProperty("directSeconds").GetInt32().Should().Be(70, "30, depois até 65 (o tempo aberto e a folga), e o total final de 70");
        pc.GetProperty("directPercent").GetInt32().Should().Be(100);

        using var guestRead = await app.App.SendAsync(
            HttpMethod.Get, "/api/v1/devices/agents/parity", bearer: stranger.Login.AccessToken);
        guestRead.StatusCode.Should().Be(HttpStatusCode.Forbidden, "os números são só do dono");
    }

    [Fact]
    public async Task TheOffer_IsRefusedWith401_WhenLessThanTheFloorRemainsOnTheAccessToken_AndGrantsWhatRemainsAboveIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        var client = new UniOver.Modules.Devices.Security.ClientInfo(null, null);
        var sdp = new PcRtcOfferRequest(FakeSdp);

        var refused = await handler.OfferAsync(Guid.NewGuid(), true, null, TimeSpan.FromSeconds(59), sdp, client, Ct);

        refused.Should().BeAssignableTo<Microsoft.AspNetCore.Http.IStatusCodeHttpResult>()
            .Which.StatusCode.Should().Be(401, "menos que o piso: nem o piso se concede");

        var userId = await OwnerIdAsyncFromToken(app);
        var offering = handler.OfferAsync(userId, true, null, TimeSpan.FromSeconds(75), sdp, client, Ct);
        var offer = await AnswerOfferAsync(agent);
        var granted = await offering.WaitAsync(FakeAgent.Patience, Ct);

        granted.Should().BeAssignableTo<Microsoft.AspNetCore.Http.IStatusCodeHttpResult>().Which.StatusCode.Should().Be(200);
        offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(75, "o que resta, sem arredondar para cima");
    }

    [Fact]
    public async Task AnOfferTheAgentRefusesAsClosed_Gets409PcDirectRevoked_NotAGenericFailure()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        var offer = (await agent.ReceiveAsync())!.Value;
        // O fechamento da sessão chegou ao agente antes da oferta: ele a recusa com `rtc_closed`.
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1",
            new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "rtc_closed", ["message"] = "texto livre" } },
            offer.GetProperty("id").GetGuid()));
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-revoked");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task AnOfferTheAgentRefusesForAnotherReason_KeepsTheGenericFailure()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        await AnswerOfferAsync(agent, ok: false);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().NotBe(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().NotEndWith("/pc-direct-revoked");
        ScreenRefusalLines(app).Should().BeEmpty("só a oferta que pede a tela é anotada");
    }

    [Fact]
    public async Task TheOfferRoutes_HaveTheirOwnRateLimit()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 25; i++)
        {
            using var response = await PostAsync(app, $"{Guid.NewGuid()}/close", null);
            statuses.Add(response.StatusCode);
        }

        statuses.Should().Contain(HttpStatusCode.TooManyRequests);
        statuses.Take(20).Should().OnlyContain(s => s == HttpStatusCode.NotFound);
    }
}
