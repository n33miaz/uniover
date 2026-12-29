using System.Net;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
    // ---- a permissão da tela: perdida no meio do caminho, e o que o convidado pode ou não abrir ----

    [Theory]
    [InlineData("pc:screen")]
    [InlineData("module:pc")]
    public async Task ScreenPermissionLostBetweenTwoOffers_RefusesTheNextOne_WithoutTouchingWhatIsOpen(string permission)
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        // Flag ligada, dono, mesmo login, mesmo aparelho e mesmo canal pai: só a permissão mudou.
        gate.Forced[permission] = false;
        using var refused = await PostAsync(app, "offer", ScreenRequest(parentId));

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0), "a oferta recusada não começa nem termina visualização");
        await ExpectStillOpenAsync(app, agent, screenId);
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenPermissionLostWhileTheAgentAnswers_Gets409_AndNoViewingIsRecorded()
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        var offer = (await agent.ReceiveAsync())!.Value;
        var screenId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();
        gate.Forced["pc:screen"] = false;
        await ReplyToOfferAsync(agent, offer);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-direct-revoked");
        (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("ANSWER-SDP", "nada do canal chega a quem perdeu o acesso");
        await ExpectRevokedCloseAsync(agent, screenId);
        ExpectScreenRefusalLogged(app, "rights_revoked", parentId, screenId);
        (await ScreenTrailAsync(app)).Should().Be((0, 0, 0));
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task LosingThePcScreenPermission_ClosesOnlyTheScreen_AndRecordsTheEndOfTheViewing()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(
                new UserAccessChange(await OwnerIdAsyncFromToken(app), UserAccessChangeKind.PermissionRemoved, Permission: "pc:screen"), Ct);
        }

        await ExpectRevokedCloseAsync(agent, screenId);
        // O próximo aviso é o fechamento pedido agora: o canal de controle não levou `revoked` nenhum.
        await ExpectStillOpenAsync(app, agent, parentId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1), "o único fechamento do controle é o pedido pelo teste");
    }

    private static readonly string[] PcWithScreen = ["module:pc", "pc:screen"];

    [Fact]
    public async Task ScreenOpensForAGuestWithTheScreenPermission_OnHisOwnPc()
    {
        await using var app = await StartScreenAppAsync();
        var (agent, guest, parentId) = await GuestWithChannelAsync(app, "Elisa", PcWithScreen, "pc.device.v1", "pc.screen.v1");
        await using var _ = agent;
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: guest.Login.AccessToken);
        (await DevicesApp.JsonAsync(status)).GetProperty("capabilities").EnumerateArray().Select(c => c.GetString())
            .Should().Contain("pc.screen.v1", "a aba Tela do app depende da capacidade no status do próprio PC");

        var posting = PostAsync(app, "offer", ScreenRequest(parentId), guest.Login.AccessToken);
        var offer = await AnswerOfferAsync(agent);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);

        opened.StatusCode.Should().Be(HttpStatusCode.OK, await opened.Content.ReadAsStringAsync(Ct));
        var screen = await DevicesApp.JsonAsync(opened);
        screen.GetProperty("scopes").EnumerateArray().Select(e => e.GetString()).Should().Equal("screen");
        offer.GetProperty("body").GetProperty("parentSessionId").GetGuid().Should().Be(parentId);
        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0));
        using var close = await PostAsync(app, $"{screen.GetProperty("sessionId").GetGuid()}/close", null, guest.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task ScreenIsRefusedForAGuestWithoutTheScreenPermission_EvenOnHisOwnPc()
    {
        await using var app = await StartScreenAppAsync();
        // Tudo o que a tela exige, menos a permissão: PC próprio, canal pai próprio e as capacidades do agente.
        var (agent, guest, parentId) = await GuestWithChannelAsync(app, "Fabio", "pc.device.v1", "pc.screen.v1");
        await using var _ = agent;

        using var refused = await PostAsync(app, "offer", ScreenRequest(parentId), guest.Login.AccessToken);

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        ExpectScreenRefusalLogged(app, "screen_permission_missing", parentId, secrets: guest.Login.AccessToken);
        (await ScreenTrailAsync(app)).Should().Be((0, 0, 0));
        using var close = await PostAsync(app, $"{parentId}/close", null, guest.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested", "nenhuma oferta de tela chegou ao agente");
    }

    [Fact]
    public async Task ScreenIsRefusedForAGuestWithTheScreenPermission_OnTheChannelOfTheOwnersPc()
    {
        await using var app = await StartScreenAppAsync();
        await using var ownerAgent = await ConnectScreenAsync(app);
        var (ownerParent, _) = await OpenAsync(app, ownerAgent);
        var ownerParentId = ownerParent.GetProperty("sessionId").GetGuid();
        var (agent, guest, _) = await GuestWithChannelAsync(app, "Gabriel", PcWithScreen, "pc.device.v1", "pc.screen.v1");
        await using var __ = agent;

        using var refused = await PostAsync(app, "offer", ScreenRequest(ownerParentId), guest.Login.AccessToken);

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        ExpectScreenRefusalLogged(app, "parent_not_open", ownerParentId, secrets: guest.Login.AccessToken);
        (await ScreenTrailAsync(app)).Should().Be((0, 0, 0));
        await ExpectStillOpenAsync(app, ownerAgent, ownerParentId);
    }

    [Fact]
    public async Task TakingTheScreenPermissionAwayFromTheGuest_ClosesHisScreen_AndKeepsTheControlChannel()
    {
        await using var app = await StartScreenAppAsync();
        var (agent, guest, parentId) = await GuestWithChannelAsync(app, "Helena", PcWithScreen, "pc.device.v1", "pc.screen.v1");
        await using var _ = agent;
        var posting = PostAsync(app, "offer", ScreenRequest(parentId), guest.Login.AccessToken);
        await AnswerOfferAsync(agent);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK, await opened.Content.ReadAsStringAsync(Ct));
        var screenId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        await AllowPermissionsChangeAsync(app);

        using var put = await app.App.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = OnlyPc },
            bearer: app.Login.AccessToken);

        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
        await ExpectRevokedCloseAsync(agent, screenId);
        using var close = await PostAsync(app, $"{parentId}/close", null, guest.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent, "o canal de controle segue com o module:pc");
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(parentId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }
}
