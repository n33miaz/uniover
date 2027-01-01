using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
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
    [Fact]
    public async Task ScreenIsAnIndependentChannelForTheSameLoginAndPcSession()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        using var status = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        var capabilities = (await DevicesApp.JsonAsync(status)).GetProperty("capabilities").EnumerateArray().Select(c => c.GetString());
        capabilities.Should().Contain("pc.screen.v1");

        var (parent, parentOffer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var request = new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId };
        var anotherLogin = await app.App.LoginAsync();

        using var refused = await PostAsync(app, "offer", request, anotherLogin.AccessToken);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var posting = PostAsync(app, "offer", request);
        var offer = await AnswerOfferAsync(agent);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var screen = await DevicesApp.JsonAsync(response);
        var screenId = screen.GetProperty("sessionId").GetGuid();
        screenId.Should().NotBe(parentId);
        screen.GetProperty("token").GetString().Should().NotBe(parent.GetProperty("token").GetString());
        screen.GetProperty("scopes").EnumerateArray().Select(scope => scope.GetString()).Should().Equal("screen");
        offer.GetProperty("deviceId").GetString().Should().Be(parentOffer.GetProperty("deviceId").GetString());
        var body = offer.GetProperty("body");
        body.GetProperty("parentSessionId").GetGuid().Should().Be(parentId);
        body.GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(90);
        body.TryGetProperty("ticket", out _).Should().BeFalse();

        var repeated = PostAsync(app, "offer", request);
        await AnswerOfferAsync(agent);
        using var replaced = await repeated.WaitAsync(FakeAgent.Patience, Ct);
        replaced.StatusCode.Should().Be(HttpStatusCode.OK);
        var replacementId = (await DevicesApp.JsonAsync(replaced)).GetProperty("sessionId").GetGuid();
        replacementId.Should().NotBe(screenId);
        var closed = (await agent.ReceiveAsync())!.Value;
        closed.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        closed.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(screenId);
        closed.GetProperty("body").GetProperty("reason").GetString().Should().Be("replaced");

        using var oldClose = await PostAsync(app, $"{screenId}/close", null);
        oldClose.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await ExpectStillOpenAsync(app, agent, replacementId);
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenRequiresAnAccountWithPermission()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var guest = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", ["module:training"]);

        using var response = await PostAsync(app, "offer",
            new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId }, guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenDoesNotJudgeTheClientNetworkEvenWithANetworkListInTheConfiguration()
    {
        // Atrás da borda a API só vê o IP público de quem chega (de casa ou da VPN): ela não decide por rede. Quem confere a
        // rede é o agente, pelo par ICE que de fato conectou. Uma lista de faixas esquecida no ambiente não pode recusar a tela.
        var extra = new Dictionary<string, string?> { ["Modules:Devices:PcScreen:AllowedNetworks:0"] = "100.64.0.0/10" };
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true, ExtraSettings = extra });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        // O IP do cliente é fixado de propósito dentro da faixa CGNAT da lista (a da VPN), para que o teste não dependa do
        // endereço padrão do servidor de teste: se a API passasse a decidir por rede, este é o caso que seria recusado.
        var posting = app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/rtc/offer", new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId },
            app.Login.AccessToken, forwardedFor: "100.64.1.5");
        await AnswerOfferAsync(agent);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("scopes").EnumerateArray().Select(scope => scope.GetString()).Should().Equal("screen");
    }

    [Fact]
    public async Task ScreenIsRefusedForTheOwnerWhileTheFlagIsOff()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId });

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await ExpectStillOpenAsync(app, agent, parentId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event.StartsWith("pc_screen"), Ct)).Should().Be(0);
    }

    [Fact]
    public async Task ScreenOfTheOwnersPc_IsRefusedForAGuestWithTheScreenPermissionButNoPcOfHisOwn()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var guest = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", [.. AccessPermissions.Grantable]);

        using var response = await PostAsync(app, "offer",
            new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId }, guest.Login.AccessToken);

        await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-unavailable");
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenOpenAndCloseLeaveTheirOwnAuditTrailWithoutTheDirectEvents()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId });
        await AnswerOfferAsync(agent);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        var screenId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        using var close = await PostAsync(app, $"{screenId}/close", null);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);

        await using var db = app.App.Db();
        var screenRows = await db.PairingAudit.Where(a => a.Event.StartsWith("pc_screen")).OrderBy(a => a.OccurredAt).ToListAsync(Ct);
        screenRows.Select(r => r.Event).Should().Equal("pc_screen_opened", "pc_screen_closed");
        screenRows.Should().OnlyContain(r => r.UserId != null && r.AgentId != null);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(1, "só o canal de controle do PC");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(0);
    }

    [Fact]
    public async Task ScreenRequiresTheAgentCapability()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        using var response = await PostAsync(app, "offer",
            new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId });

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-unavailable");
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenRequiresADeviceIdFromTheLoginSession()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var now = app.App.Time.GetUtcNow();
        var token = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = UniOverAuth.Issuer,
            Audience = UniOverAuth.ApiAudience,
            IssuedAt = now.UtcDateTime,
            NotBefore = now.UtcDateTime,
            Expires = now.AddMinutes(5).UtcDateTime,
            SigningCredentials = app.App.Services.GetRequiredService<JwtKeySet>().SigningCredentials,
            Claims = new Dictionary<string, object>
            {
                [UniOverAuth.SubjectClaim] = (await OwnerIdAsyncFromToken(app)).ToString(),
                [UniOverAuth.RoleClaim] = AccountRoles.Owner,
            },
        });

        using var response = await PostAsync(app, "offer",
            new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId }, token);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-forbidden");
        ExpectScreenRefusalLogged(app, "login_session_missing", parentId, secrets: token);
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenRejectsADeniedDeviceWhileTheParentChannelIsOpen()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true });
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");
        var (parent, offer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var deviceId = offer.GetProperty("deviceId").GetString()!;
        app.App.Services.GetRequiredService<PcDeviceStates>().Set(app.Agent.Slug, deviceId, "denied");

        using var response = await PostAsync(app, "offer",
            new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId });

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-device-denied");
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenAfterTheParentChannelWasClosed_IsRefused()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        await CloseOpenChannelAsync(app, agent, parentId);

        using var refused = await PostAsync(app, "offer", ScreenRequest(parentId));

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        (await ScreenTrailAsync(app)).Should().Be((0, 0, 1));
    }

    [Fact]
    public async Task ScreenWhoseParentChannelClosesWhileTheAgentAnswers_Gets409_AndNoViewingIsRecorded()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        var offer = (await agent.ReceiveAsync())!.Value;
        var screenId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();
        await CloseOpenChannelAsync(app, agent, parentId);
        await ReplyToOfferAsync(agent, offer);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-direct-revoked");
        (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("ANSWER-SDP");
        await ExpectRevokedCloseAsync(agent, screenId);
        ExpectScreenRefusalLogged(app, "closed_during_negotiation", parentId, screenId);
        (await ScreenTrailAsync(app)).Should().Be((0, 0, 1));
    }

    [Theory]
    [InlineData("pending", "pc-device-pending")]
    [InlineData("denied", "pc-device-denied")]
    public async Task ScreenDeviceThatLosesTheApprovalBetweenTwoOffers_RefusesTheNextOne(string state, string problemType)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, parentOffer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        app.App.Services.GetRequiredService<PcDeviceStates>()
            .Set(app.Agent.Slug, parentOffer.GetProperty("deviceId").GetString()!, state);
        using var refused = await PostAsync(app, "offer", ScreenRequest(parentId));

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, problemType);
        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0));
        // A API só recusa a oferta nova: ela não fecha o que já estava aberto (e a oferta recusada nem chega ao agente).
        await ExpectStillOpenAsync(app, agent, screenId);
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Theory]
    [InlineData("device_pending", "pc-device-pending")]
    [InlineData("device_denied", "pc-device-denied")]
    [InlineData("device_unknown", "pc-device-unknown")]
    public async Task ScreenOfferTheAgentRefusesForTheDevice_Gets403_KeepsTheEarlierViewing_AndRecordsNothing(
        string code, string problemType)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        // A API ainda não sabe de nada: quem recusa é o agente, na resposta à oferta.
        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        var offer = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" },
        }, offer.GetProperty("id").GetGuid()));
        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, problemType);
        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0));
        await ExpectStillOpenAsync(app, agent, screenId);
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task ScreenRequiresAnAgentThatDeclaresTheDeviceApproval()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.screen.v1");
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        using var refused = await PostAsync(app, "offer", ScreenRequest(parentId));

        await ExpectProblemAsync(refused, HttpStatusCode.Forbidden, "pc-direct-forbidden");
        (await ScreenTrailAsync(app)).Should().Be((0, 0, 0));
        await ExpectStillOpenAsync(app, agent, parentId);
    }
}
