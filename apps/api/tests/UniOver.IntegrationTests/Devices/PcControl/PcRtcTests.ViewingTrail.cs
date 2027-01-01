using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    [Fact]
    public async Task ScreenReplacedByANewOffer_RecordsTheEndOfTheOldViewingAndTheStartOfTheNewOne()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var first = await OpenScreenAsync(app, agent, parentId);

        await OpenScreenAsync(app, agent, parentId, replacing: first);

        ScreenRefusalLines(app).Should().BeEmpty("oferta aceita não é recusa");
        (await ScreenTrailAsync(app)).Should().Be((2, 1, 0));
    }

    [Fact]
    public async Task ScreenClosedByTheAgent_RecordsTheEndOfTheViewingOnce_AndKeepsTheControlChannel()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        // É o aviso que o agente manda quando a visualização acaba sozinha no PC (parada na bandeja ou vida máxima).
        var closed = agent.Envelope("pc.rtc.closed.v1", new JsonObject { ["sessionId"] = screenId, ["reason"] = "requested" });
        await agent.SendTextAsync(closed);
        await agent.SendTextAsync(closed);
        await TransportApp.WaitUntilAsync(
            async () => await CountAuditAsync(app, "pc_screen_closed") >= 1, "fim da visualização gravado");

        using var late = await PostAsync(app, $"{screenId}/close", null);
        late.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 0));
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenRevokedByLogout_RecordsTheEndOfTheViewingApartFromTheControlChannel()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: app.Login.AccessToken);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectBothRevokedAsync(agent, parentId, screenId);
        await TransportApp.WaitUntilAsync(
            async () => await ScreenTrailAsync(app) == (1, 1, 1), "trilha dos dois fechamentos");
    }

    [Fact]
    public async Task ScreenRevocationThatFoundTheAgentOffline_RecordsTheEndOfTheViewingWhenItComesBack()
    {
        await using var app = await StartScreenAppAsync();
        var first = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, first);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, first, parentId);
        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: app.Login.AccessToken);
        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0), "o aviso não alcançou o agente");

        await using var back = await ConnectScreenAsync(app);
        await back.SendTextAsync(back.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(),
            ["at"] = "2026-11-01T14:00:00Z",
        }));

        await ExpectBothRevokedAsync(back, parentId, screenId);
        await TransportApp.WaitUntilAsync(
            async () => await ScreenTrailAsync(app) == (1, 1, 1), "trilha dos dois fechamentos");
    }
}
