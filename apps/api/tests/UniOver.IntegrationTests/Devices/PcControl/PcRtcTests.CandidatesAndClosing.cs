using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    // ---- candidatos e a vida curta do token ----

    [Fact]
    public async Task ALateCandidate_IsRelayedToTheAgent_WhileTheNegotiationWindowIsOpen()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        using var response = await PostAsync(
            app, $"{sessionId}/candidates", new { candidate = "candidate:1 1 udp 1 192.168.1.9 5000 typ host", sdpMid = "0", sdpMLineIndex = 0 });
        var relayed = (await agent.ReceiveAsync())!.Value;

        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        relayed.GetProperty("type").GetString().Should().Be("pc.rtc.candidate.v1");
        relayed.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        relayed.GetProperty("body").GetProperty("candidate").GetString().Should().StartWith("candidate:1");
    }

    [Fact]
    public async Task TheNegotiationWindowExpiresWithTheToken_AndALaterCandidateGets410()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        app.App.Time.Advance(TimeSpan.FromSeconds(31));
        using var response = await PostAsync(
            app, $"{sessionId}/candidates", new { candidate = "candidate:1 1 udp 1 192.168.1.9 5000 typ host" });

        response.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-expired");
    }

    [Theory]
    [InlineData("")]
    [InlineData("não-é-candidato")]
    public async Task AMalformedCandidate_Gets400(string candidate)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);

        using var response = await PostAsync(app, $"{answer.GetProperty("sessionId").GetGuid()}/candidates", new { candidate });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task ACandidateForASessionThatNeverExisted_Gets410()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        using var response = await PostAsync(
            app, $"{Guid.NewGuid()}/candidates", new { candidate = "candidate:1 1 udp 1 192.168.1.9 5000 typ host" });

        response.StatusCode.Should().Be(HttpStatusCode.Gone);
    }

    // ---- fechar e a trilha ----

    [Fact]
    public async Task Closing_TellsTheAgent_AndTheTrailHasOneOpenedAndOneClosedLineWithNoSdpOrToken()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, offer) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        using var close = await PostAsync(app, $"{sessionId}/close", null);
        var told = (await agent.ReceiveAsync())!.Value;
        using var again = await PostAsync(app, $"{sessionId}/close", null);

        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
        again.StatusCode.Should().Be(HttpStatusCode.NotFound, "fechar duas vezes grava uma linha só");
        await using var db = app.App.Db();
        var rows = await db.PairingAudit.Where(a => a.Event.StartsWith("pc_direct")).OrderBy(a => a.OccurredAt).ToListAsync(Ct);
        rows.Select(r => r.Event).Should().Equal("pc_direct_opened", "pc_direct_closed");
        rows.Should().OnlyContain(r => r.UserId != null && r.AgentId != null);
        JsonSerializer.Serialize(rows.Select(r => new { r.Event, r.Ip, r.UserAgent })).Should()
            .NotContain(offer.GetProperty("body").GetProperty("token").GetString()!)
            .And.NotContain("fingerprint");
    }

    [Fact]
    public async Task WhenTheAgentReportsTheChannelClosed_TheTrailGetsTheClosedLineOnce()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        var closed = agent.Envelope("pc.rtc.closed.v1", new JsonObject { ["sessionId"] = sessionId, ["reason"] = "idle" });
        await agent.SendTextAsync(closed);
        await agent.SendTextAsync(closed);
        await TransportApp.WaitUntilAsync(async () =>
        {
            await using var db = app.App.Db();
            return await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed") >= 1;
        }, "fechamento gravado");

        await using var check = app.App.Db();
        (await check.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1);
        using var late = await PostAsync(app, $"{sessionId}/close", null);
        late.StatusCode.Should().Be(HttpStatusCode.NotFound, "a sessão já saiu da memória");
    }

    [Fact]
    public async Task AClosedReportForASessionThatIsNotTheAgents_IsIgnored()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        await agent.SendTextAsync(agent.Envelope("pc.rtc.closed.v1", new JsonObject { ["sessionId"] = Guid.NewGuid(), ["reason"] = "idle" }));
        await Task.Delay(300, Ct);

        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_direct"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task ANewOffer_ReplacesTheOpenChannel_TheAgentIsToldAndTheOldSessionIsGone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (first, _) = await OpenAsync(app, agent);
        var firstId = first.GetProperty("sessionId").GetGuid();

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        await AnswerOfferAsync(agent);
        var replaced = (await agent.ReceiveAsync())!.Value;
        using var second = await posting.WaitAsync(FakeAgent.Patience, Ct);

        second.StatusCode.Should().Be(HttpStatusCode.OK);
        replaced.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        replaced.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(firstId);
        replaced.GetProperty("body").GetProperty("reason").GetString().Should().Be("replaced");
        using var oldClose = await PostAsync(app, $"{firstId}/close", null);
        oldClose.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Theory]
    [InlineData("device_pending", "pc-device-pending")]
    [InlineData("device_denied", "pc-device-denied")]
    [InlineData("device_unknown", "pc-device-unknown")]
    public async Task AnOfferTheAgentRefusesForTheDevice_NeverClosesTheChannelOfTheApprovedDevice(string code, string problemType)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1");
        var (first, _) = await OpenAsync(app, agent);
        var firstId = first.GetProperty("sessionId").GetGuid();
        var other = await app.App.LoginAsync(); // outro aparelho (outra sessão), ainda não aprovado no PC

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, other.AccessToken);
        var command = (await agent.ReceiveAsync())!.Value;
        command.GetProperty("type").GetString().Should().Be("pc.rtc.offer.v1");
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" },
        }, command.GetProperty("id").GetGuid()));
        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);

        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(refused)).GetProperty("type").GetString().Should().EndWith(problemType);
        // O canal do aparelho aprovado segue: nenhum `replaced` foi mandado, e o dono ainda fecha a sessão dele.
        await ExpectStillOpenAsync(app, agent, firstId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1, "só o fechamento pedido agora");
    }

    [Fact]
    public async Task AnOfferTheAgentRefusesAsClosed_NeverReplacesTheEarlierChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (first, _) = await OpenAsync(app, agent);
        var firstId = first.GetProperty("sessionId").GetGuid();

        // `rtc_closed` é a recusa de ANTES da troca do par: o canal que já existia segue, sem `replaced` e sem trilha de fechamento.
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        var command = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject { ["code"] = "rtc_closed", ["message"] = "texto livre" },
        }, command.GetProperty("id").GetGuid()));
        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);

        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(refused)).GetProperty("type").GetString().Should().EndWith("pc-direct-revoked");
        await ExpectStillOpenAsync(app, agent, firstId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1, "só o fechamento pedido agora");
    }

    [Fact]
    public async Task WhenTheReplacementOfferFails_TheClosedLineOfTheOldChannelIsStillRecorded()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        await OpenAsync(app, agent);

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        await AnswerOfferAsync(agent, ok: false);
        (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadGateway);
        await using var db = app.App.Db();
        var events = await db.PairingAudit.Where(a => a.Event.StartsWith("pc_direct")).Select(a => a.Event).ToListAsync(Ct);
        events.Should().BeEquivalentTo(["pc_direct_opened", "pc_direct_closed"]);
    }
}
