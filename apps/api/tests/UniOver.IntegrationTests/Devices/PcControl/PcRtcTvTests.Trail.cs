using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTvTests
{
    // ---- a trilha da TV ----

    [Fact]
    public async Task TheTvTrail_GetsTheOpening_AndTheSumTheAgentReportsAtTheClose_NeverAKeyPerLine()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var (opened, _) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = TvOnly, tvId });
        Guid sessionId;
        using (opened)
        {
            sessionId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        }

        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.closed.v1",
            new JsonObject { ["sessionId"] = sessionId, ["reason"] = "idle", ["tvKeys"] = 42, ["tvTexts"] = 2 }));

        await TransportApp.WaitUntilAsync(async () =>
        {
            await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
            return await tvs.CommandAudit.AnyAsync(a => a.TvId == tvId && a.Detail == "via=direct count=42 reason=idle", Ct);
        }, "a soma das teclas na trilha da TV");

        await using var db = TvApp.CreateContext(app.App.Database.OwnerConnection);
        var rows = await db.CommandAudit.AsNoTracking().Where(a => a.TvId == tvId).OrderBy(a => a.OccurredAt).ToListAsync(Ct);
        rows.Select(a => (a.Command, a.Detail)).Should().Contain(("tv.key", "via=direct opened"));
        rows.Select(a => (a.Command, a.Detail)).Should().Contain(("tv.key", "via=direct count=42 reason=idle"));
        rows.Select(a => (a.Command, a.Detail)).Should().Contain(("tv.text", "via=direct count=2 reason=idle"));
        rows.Should().HaveCountLessThanOrEqualTo(3, "uma linha por abertura e por soma, nunca uma por tecla");
    }

    [Fact]
    public async Task TheSumOfAChannelTheApiClosedItself_StillReachesTheTvTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var (opened, _) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = TvOnly, tvId });
        Guid sessionId;
        using (opened)
        {
            sessionId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        }

        using (var close = await PostAsync(app, $"{sessionId}/close", null))
        {
            close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await ExpectCloseAsync(agent, sessionId, "requested");
        // O agente avisa a soma depois de fechar a pedido da API: a sessão já saiu do registro, mas a API ainda sabe de quem ela era.
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.closed.v1", new JsonObject { ["sessionId"] = sessionId, ["reason"] = "requested", ["tvKeys"] = 7, ["tvTexts"] = 0 }));

        await TransportApp.WaitUntilAsync(async () =>
        {
            await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
            return await tvs.CommandAudit.AnyAsync(a => a.TvId == tvId && a.Detail == "via=direct count=7 reason=requested", Ct);
        }, "a soma da sessão fechada pela API");
    }
}
