using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTvTests
{
    // ---- o que o canal leva ----

    [Fact]
    public async Task TheOwnersOffer_WithBothScopes_CarriesThemToTheAgent_AndTheAnswerSaysWhatWasGranted()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);

        var (response, offer) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = PcAndTv, tvId });

        using (response)
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("scopes").EnumerateArray().Select(s => s.GetString())
                .Should().Equal("pc", "tv");
        }

        offer.GetProperty("body").GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("pc", "tv");
    }

    [Fact]
    public async Task AnOfferWithoutScopes_IsThePcOnlyOfferOfAlways_WithNoScopesFieldForTheAgent()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);

        var (response, offer) = await OfferAsync(app, agent, new { sdp = FakeSdp });

        using (response)
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("pc");
        }

        offer.GetProperty("body").TryGetProperty("scopes", out _).Should().BeFalse("o esquema de um agente anterior é fechado");
    }

    [Fact]
    public async Task AnAgentWithoutTheTvCapability_NeverGetsTheTvScope()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc);
        var tvId = await SeedTvAsync(app);

        // Pc + tv: o canal abre só com o PC, sem o campo que o agente anterior recusaria.
        var (both, offer) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = PcAndTv, tvId });
        using (both)
        {
            both.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(both)).GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("pc");
        }

        offer.GetProperty("body").TryGetProperty("scopes", out _).Should().BeFalse();

        // Só a TV: nada a abrir, e nada é enviado ao agente.
        using var tvOnly = await PostAsync(app, "offer", new { sdp = FakeSdp, scopes = TvOnly, tvId });
        tvOnly.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(tvOnly)).GetProperty("type").GetString().Should().EndWith("/pc-direct-unavailable");
    }

    [Fact]
    public async Task AnOfferForPcAndTv_TheAgentRefusesForTheDevice_IsRepeatedForTheTvOnly_AndNeverLoops()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, TvRtc, "pc.device.v1");
        var tvId = await SeedTvAsync(app);

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp, scopes = PcAndTv, tvId });
        var first = (await agent.ReceiveAsync())!.Value;
        first.GetProperty("body").GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("pc", "tv");
        // O aparelho ainda não foi aprovado no PC: o agente é o primeiro a saber e recusa a oferta inteira, antes de criar o par.
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject { ["code"] = "device_pending", ["message"] = "texto livre do agente" },
        }, first.GetProperty("id").GetGuid()));

        // A mesma oferta volta só com a TV (a aprovação do aparelho é do PC): o agente a atende e o app recebe o que ficou.
        var second = await AnswerOfferAsync(agent);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        second.GetProperty("body").GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("tv");
        second.GetProperty("body").GetProperty("sdp").GetString().Should().Be(FakeSdp);
        second.TryGetProperty("deviceId", out _).Should().BeFalse("o canal só da TV não leva o aparelho");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("tv");
    }

    [Fact]
    public async Task AnOfferWhoseTvDisappearsWhileTheAgentAccepts_IsRevoked_AndStillReplacesThePreviousChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var (first, _) = await OfferAsync(app, agent, new { sdp = FakeSdp });
        Guid firstId;
        using (first)
        {
            firstId = (await DevicesApp.JsonAsync(first)).GetProperty("sessionId").GetGuid();
        }

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp, scopes = PcAndTv, tvId });
        var command = (await agent.ReceiveAsync())!.Value;
        var secondId = command.GetProperty("body").GetProperty("sessionId").GetGuid();
        // A TV some entre a primeira conferência e a aceitação do agente, sem o aviso da outbox (que o ouvinte acharia pela sessão).
        await using (var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection))
        {
            await tvs.Tvs.Where(t => t.Id == tvId).ExecuteDeleteAsync(Ct);
        }

        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.answer.v1",
            new JsonObject { ["sessionId"] = secondId, ["sdp"] = "ANSWER-SDP" },
            command.GetProperty("id").GetGuid()));
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-revoked");
        // O agente já tinha trocado o par ao aceitar: o canal anterior sai do registro mesmo assim, e o novo nunca chega ao app.
        await ExpectCloseAsync(agent, firstId, "replaced");
        await ExpectCloseAsync(agent, secondId, "revoked");
    }

    [Fact]
    public async Task AGuestWithTheTvControl_GetsATvOnlyChannel_WithoutTheDeviceFieldsOfThePc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        var tvId = await SeedTvAsync(app, guest.UserId);

        var (response, offer) = await OfferAsync(
            app, agent, new { sdp = FakeSdp, scopes = TvOnly, tvId }, guest.Login.AccessToken);

        using (response)
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var granted = await DevicesApp.JsonAsync(response);
            granted.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("tv");
            granted.GetProperty("agentId").ValueKind.Should().Be(JsonValueKind.Null, "o PC é de outra pessoa");
        }

        offer.GetProperty("body").GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("tv");
        offer.TryGetProperty("deviceId", out _).Should().BeFalse("o canal só da TV não depende da aprovação do aparelho no PC");
    }

    [Fact]
    public async Task AGuestWithoutTheTvControl_OrWithoutTheTv_GetsNothing_AndTheAgentIsNotTouched()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var viewOnly = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Visita", ["module:tv"]);
        var notAMember = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        var tvId = await SeedTvAsync(app, viewOnly.UserId);

        using var noControl = await PostAsync(app, "offer", new { sdp = FakeSdp, scopes = TvOnly, tvId }, viewOnly.Login.AccessToken);
        using var otherTv = await PostAsync(app, "offer", new { sdp = FakeSdp, scopes = TvOnly, tvId }, notAMember.Login.AccessToken);

        noControl.StatusCode.Should().Be(HttpStatusCode.Forbidden, "sem tv:control nem a rota abre");
        otherTv.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a TV não é das dela");
        (await DevicesApp.JsonAsync(otherTv)).GetProperty("type").GetString().Should().EndWith("/pc-direct-forbidden");
    }
}
