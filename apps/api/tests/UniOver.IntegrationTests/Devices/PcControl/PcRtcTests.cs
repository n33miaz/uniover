using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// O canal direto (WebRTC) do controle do PC: a API só faz a sinalização autenticada. Cobre o repasse da oferta ao agente pelo
/// canal que já existe (resposta e token de volta), que só o dono do PC abre o canal, a vida curta do token, o fechamento por
/// quem pediu ou pelo agente e a trilha, sem SDP nem token em lugar nenhum.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PcRtcTests(PostgresFixture postgres)
{
    private const string Control = "pc.control.v1";
    private const string Rtc = "pc.rtc.v1";
    private const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    private static readonly string[] ScreenScopes = ["screen"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, params string[] capabilities)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities);
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello processado");
        return agent;
    }

    private static Task<FakeAgent> ConnectDirectAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc);

    private static Task<HttpResponseMessage> PostAsync(TransportApp app, string path, object? body, string? token = null) =>
        app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{path}", body, token ?? app.Login.AccessToken);

    /// <summary>O agente simulado atende a oferta como o de verdade: a resposta SDP primeiro, depois o resultado do comando.</summary>
    private static async Task<JsonElement> AnswerOfferAsync(FakeAgent agent, string answerSdp = "ANSWER-SDP", bool ok = true)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        var body = command.GetProperty("body");
        if (ok)
        {
            await agent.SendTextAsync(agent.Envelope(
                "pc.rtc.answer.v1",
                new JsonObject { ["sessionId"] = body.GetProperty("sessionId").GetGuid(), ["sdp"] = answerSdp },
                command.GetProperty("id").GetGuid()));
        }

        var result = ok
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "rtc_unavailable", ["message"] = "texto livre" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
        return command;
    }

    private static async Task<(JsonElement Answer, JsonElement Offer)> OpenAsync(
        TransportApp app, FakeAgent agent, bool replacing = false)
    {
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        var offer = await AnswerOfferAsync(agent);
        if (replacing)
        {
            // Um canal já aberto: a API só fecha o anterior (avisando o agente) DEPOIS de o agente aceitar a oferta nova.
            (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        }

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response), offer);
    }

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

    private static async Task<Guid> CurrentPcAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/status", bearer: app.Login.AccessToken);
        return (await DevicesApp.JsonAsync(response)).GetProperty("agentId").GetGuid();
    }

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

    // ---- a liberação da tela: permissão, dono, aparelho, canal pai e a trilha de começo e fim ----

    /// <summary>
    /// Respostas forçadas por permissão sobre a porta de verdade. O dono tem o catálogo inteiro e não há rota que lhe tire uma
    /// permissão: sem isto a conferência de <c>pc:screen</c> nunca decidiria nada num teste.
    /// </summary>
    private sealed class GrantGate
    {
        public ConcurrentDictionary<string, bool> Forced { get; } = new(StringComparer.Ordinal);
    }

    private sealed class GatedGrants(IAccessGrants inner, GrantGate gate) : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) =>
            gate.Forced.TryGetValue(permission, out var forced) ? Task.FromResult(forced) : inner.HasAsync(userId, permission, cancellationToken);

        // A permissão retirada também sai da lista: só o limite de uso a deixa na lista e recusa a conferência (ADR 0051).
        public async Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            [.. (await inner.GetAsync(userId, cancellationToken)).Where(p => !gate.Forced.TryGetValue(p, out var forced) || forced)];
    }

    private Task<TransportApp> StartScreenAppAsync(GrantGate? gate = null) =>
        TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            PcScreen = true,
            ConfigureServices = gate is null
                ? null
                : services => services.AddSingleton<IAccessGrants>(
                    provider => new GatedGrants(provider.GetRequiredService<AccessGrantsService>(), gate)),
        });

    /// <summary>A entrega ao agente de verdade, menos a das mensagens que o teste perde no caminho.</summary>
    private sealed class LossyGateway(IAgentGateway inner, Func<OutboundMessage, bool> lost) : IAgentGateway
    {
        public Task<Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default) =>
            lost(message) ? Task.FromResult(Result.Failure(AgentErrors.Offline)) : inner.SendAsync(agentId, message, cancellationToken);

        public Task<Result<AgentReply>> RequestAsync(
            string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default) =>
            lost(message)
                ? Task.FromResult(Result.Failure<AgentReply>(AgentErrors.Timeout))
                : inner.RequestAsync(agentId, message, timeout, cancellationToken);
    }

    private Task<TransportApp> StartLossyScreenAppAsync(Func<OutboundMessage, bool> lost) =>
        TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            PcScreen = true,
            ConfigureServices = services => services.AddSingleton<IAgentGateway>(
                provider => new LossyGateway(provider.GetRequiredService<AgentGateway>(), lost)),
        });

    private static Task<FakeAgent> ConnectScreenAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1");

    private static object ScreenRequest(Guid parentId) => new { sdp = FakeSdp, scopes = ScreenScopes, parentSessionId = parentId };

    /// <summary>Abre a tela sobre o canal pai; com <paramref name="replacing"/>, consome o aviso <c>replaced</c> da visualização anterior.</summary>
    private static async Task<Guid> OpenScreenAsync(TransportApp app, FakeAgent agent, Guid parentId, Guid? replacing = null)
    {
        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        await AnswerOfferAsync(agent);
        if (replacing is { } old)
        {
            var told = (await agent.ReceiveAsync())!.Value;
            told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(old);
            told.GetProperty("body").GetProperty("reason").GetString().Should().Be("replaced");
        }

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("sessionId").GetGuid();
    }

    private static async Task<int> CountAuditAsync(TransportApp app, string auditEvent)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.CountAsync(a => a.Event == auditEvent, Ct);
    }

    /// <summary>Quantas linhas de começo e de fim de visualização, e quantas de fechamento do canal de controle.</summary>
    private static async Task<(int ScreenOpened, int ScreenClosed, int DirectClosed)> ScreenTrailAsync(TransportApp app) =>
        (await CountAuditAsync(app, "pc_screen_opened"),
            await CountAuditAsync(app, "pc_screen_closed"),
            await CountAuditAsync(app, "pc_direct_closed"));

    private static async Task ExpectProblemAsync(HttpResponseMessage response, HttpStatusCode status, string problemType)
    {
        response.StatusCode.Should().Be(status);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/" + problemType);
    }

    /// <summary>Os dois avisos <c>revoked</c> (controle e tela), em qualquer ordem.</summary>
    private static async Task ExpectBothRevokedAsync(FakeAgent agent, Guid parentId, Guid screenId)
    {
        var closed = new List<Guid>();
        for (var i = 0; i < 2; i++)
        {
            var told = (await agent.ReceiveAsync())!.Value;
            told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
            told.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");
            closed.Add(told.GetProperty("body").GetProperty("sessionId").GetGuid());
        }

        closed.Should().BeEquivalentTo([parentId, screenId]);
    }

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

    // ---- a tela aberta segue por mais um período ----

    private static Task<HttpResponseMessage> ExtendAsync(TransportApp app, Guid screenId, Guid parentId, string? token = null) =>
        PostAsync(app, $"{screenId}/extend", new { parentSessionId = parentId }, token);

    private static async Task<JsonElement> AnswerExtendAsync(FakeAgent agent, string? refusal = null)
    {
        var command = (await agent.ReceiveAsync())!.Value;
        command.GetProperty("type").GetString().Should().Be("pc.rtc.extend.v1");
        var result = refusal is null
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = refusal, ["message"] = "texto livre" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
        return command;
    }

    [Fact]
    public async Task AnOpenScreen_IsExtendedWithoutAnOffer_AndLeavesNoNewTrail()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, offer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        for (var period = 0; period < 3; period++)
        {
            var posting = ExtendAsync(app, screenId, parentId);
            var command = await AnswerExtendAsync(agent);
            command.GetProperty("deviceId").GetString().Should().Be(offer.GetProperty("deviceId").GetString());
            var body = command.GetProperty("body");
            body.GetProperty("sessionId").GetGuid().Should().Be(screenId);
            body.GetProperty("parentSessionId").GetGuid().Should().Be(parentId);
            body.GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(90);
            using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await DevicesApp.JsonAsync(response)).GetProperty("expiresInSeconds").GetInt32().Should().Be(90);
        }

        (await ScreenTrailAsync(app)).Should().Be((1, 0, 0));
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Theory]
    [InlineData("invalid_message", HttpStatusCode.Conflict)]
    [InlineData("rtc_closed", HttpStatusCode.Gone)]
    [InlineData("device_denied", HttpStatusCode.Forbidden)]
    public async Task ARefusedExtension_LeavesTheOpenScreenAsItWas(string code, HttpStatusCode status)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        await AnswerExtendAsync(agent, code);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(status);
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Fact]
    public async Task OnlyTheLoginThatOpenedTheScreen_ExtendsIt_AndOnlyOnItsOwnChannel()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        var anotherLogin = await app.App.LoginAsync();

        using var other = await ExtendAsync(app, screenId, parentId, anotherLogin.AccessToken);
        other.StatusCode.Should().Be(HttpStatusCode.Gone);
        using var unknown = await ExtendAsync(app, Guid.CreateVersion7(), parentId);
        unknown.StatusCode.Should().Be(HttpStatusCode.Gone);
        using var elsewhere = await ExtendAsync(app, screenId, Guid.CreateVersion7());
        elsewhere.StatusCode.Should().Be(HttpStatusCode.Gone);
        using var invalid = await PostAsync(app, $"{screenId}/extend", new { });
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // Nenhum deles chegou ao agente: o próximo aviso é o fechamento pedido agora.
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    /// <summary>O agente avisa que o canal de controle caiu; a tela dele segue aberta no PC, à espera do próximo.</summary>
    private static async Task DropControlAsync(TransportApp app, FakeAgent agent, Guid parentId)
    {
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.closed.v1", new JsonObject { ["sessionId"] = parentId, ["reason"] = "failed" }));
        await TransportApp.WaitUntilAsync(
            async () => await CountAuditAsync(app, "pc_direct_closed") == 1, "a queda do canal de controle na trilha");
    }

    [Fact]
    public async Task AScreenWhoseChannelDropped_IsExtendedOnTheNextChannelOfTheSameLogin()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);

        using var orphan = await ExtendAsync(app, screenId, parentId);
        orphan.StatusCode.Should().Be(HttpStatusCode.Gone, "sem canal de controle ninguém estende a tela");
        var (next, _) = await OpenAsync(app, agent);
        var nextId = next.GetProperty("sessionId").GetGuid();
        for (var period = 0; period < 2; period++)
        {
            var posting = ExtendAsync(app, screenId, nextId);
            var command = await AnswerExtendAsync(agent);
            command.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(screenId);
            command.GetProperty("body").GetProperty("parentSessionId").GetGuid().Should().Be(nextId);
            using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await ScreenTrailAsync(app)).Should().Be((1, 0, 1), "é a mesma visualização");
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Fact]
    public async Task AScreenTheAgentDoesNotGiveToTheNextChannel_StaysWithTheOneItHad()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);
        var (next, _) = await OpenAsync(app, agent);

        var posting = ExtendAsync(app, screenId, next.GetProperty("sessionId").GetGuid());
        await AnswerExtendAsync(agent, "rtc_closed");
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.Gone);
        app.App.Services.GetRequiredService<PcRtcSessions>()
            .FindWhere(await OwnerIdAsyncFromToken(app), s => s.Id == screenId).Should().ContainSingle()
            .Which.ParentSessionId.Should().Be(parentId);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TheChannelOfAnotherLogin_EndsTheScreenOfTheLastOne_BeforeItsTokenIsGiven(bool dropped)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        if (dropped)
        {
            await DropControlAsync(app, agent, parentId);
        }

        var anotherLogin = await app.App.LoginAsync();
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        await AnswerOfferAsync(agent);
        var told = new List<Guid>();
        for (var i = 0; i < (dropped ? 1 : 2); i++)
        {
            var close = (await agent.ReceiveAsync())!.Value;
            close.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
            told.Add(close.GetProperty("body").GetProperty("sessionId").GetGuid());
        }

        told.Should().BeEquivalentTo(dropped ? [screenId] : new[] { parentId, screenId });
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        var nextId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        using var taken = await ExtendAsync(app, screenId, nextId, anotherLogin.AccessToken);
        taken.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1));
    }

    [Fact]
    public async Task WhenTheScreenOfTheLastLoginCannotBeClosed_TheChannelOfAnotherLoginIsNotGiven()
    {
        Guid? unreachable = null;
        await using var app = await StartLossyScreenAppAsync(
            message => message.Type == "pc.rtc.close.v1" && message.Body.GetProperty("sessionId").GetGuid() == unreachable);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);
        var anotherLogin = await app.App.LoginAsync();

        unreachable = screenId;
        var refusing = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        var offer = await AnswerOfferAsync(agent);
        using (var refused = await refusing.WaitAsync(FakeAgent.Patience, Ct))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        }

        await ExpectRevokedCloseAsync(agent, offer.GetProperty("body").GetProperty("sessionId").GetGuid());
        (await ScreenTrailAsync(app)).ScreenClosed.Should().Be(0, "o aviso não alcançou o agente");

        // A tela segue no registro: a tentativa seguinte a fecha antes de entregar o canal.
        unreachable = null;
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        await AnswerOfferAsync(agent);
        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(screenId);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ScreenTrailAsync(app)).ScreenClosed.Should().Be(1);
    }

    [Fact]
    public async Task AfterARestart_AScreenWhoseExtensionHadNoAnswer_StillEndsBeforeTheChannelOfAnotherLogin()
    {
        await using var app = await StartLossyScreenAppAsync(message => message.Type == "pc.rtc.extend.v1");
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var ownerId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        var control = registry.TakeOwned(parent.GetProperty("sessionId").GetGuid(), ownerId)!;
        var restored = registry.Restore(control with { Id = Guid.CreateVersion7() }).Session!;
        var screenId = Guid.CreateVersion7();

        using var unanswered = await ExtendAsync(app, screenId, restored.Id);
        unanswered.IsSuccessStatusCode.Should().BeFalse();

        // O agente pode ter recebido o prazo novo: a tela fica no registro, com o login que a declarou.
        var anotherLogin = await app.App.LoginAsync();
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, anotherLogin.AccessToken);
        await AnswerOfferAsync(agent);
        var told = new List<Guid>();
        for (var i = 0; i < 2; i++)
        {
            told.Add((await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("sessionId").GetGuid());
        }

        told.Should().BeEquivalentTo([restored.Id, screenId]);
        using var opened = await posting.WaitAsync(FakeAgent.Patience, Ct);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task LosingThePermission_EndsAScreenThatWaitsForTheNextChannel()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);
        await DropControlAsync(app, agent, parentId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(
                new UserAccessChange(await OwnerIdAsyncFromToken(app), UserAccessChangeKind.PermissionRemoved, Permission: "pc:screen"), Ct);
        }

        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1));
    }

    [Theory]
    [InlineData("pc:screen")]
    [InlineData("module:pc")]
    public async Task WithoutThePermission_TheScreenIsNotExtended(string permission)
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        gate.Forced[permission] = false;
        using var refused = await ExtendAsync(app, screenId, parentId);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ThePermissionLostWhileTheAgentAnswers_EndsTheScreen()
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        var command = (await agent.ReceiveAsync())!.Value;
        gate.Forced["pc:screen"] = false;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));

        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 0), "a visualização terminou, e a trilha diz quando");
        await ExpectStillOpenAsync(app, agent, parentId);
    }

    [Fact]
    public async Task TheChannelThatDropsWhileTheAgentAnswers_LeavesTheScreenOpen_ForTheNextOne()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        var command = (await agent.ReceiveAsync())!.Value;
        await DropControlAsync(app, agent, parentId);
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));

        using (var response = await posting.WaitAsync(FakeAgent.Patience, Ct))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Gone, "só o canal caiu: a permissão segue valendo");
        }

        (await ScreenTrailAsync(app)).Should().Be((1, 0, 1), "a visualização não terminou");

        // O próximo aviso ao agente é a oferta do canal seguinte (nenhum fechamento da tela), e a tela segue nele.
        var (next, _) = await OpenAsync(app, agent);
        var again = ExtendAsync(app, screenId, next.GetProperty("sessionId").GetGuid());
        await AnswerExtendAsync(agent);
        using var extended = await again.WaitAsync(FakeAgent.Patience, Ct);
        extended.StatusCode.Should().Be(HttpStatusCode.OK);
        await ExpectStillOpenAsync(app, agent, screenId);
    }

    [Fact]
    public async Task ThePermissionLostWithTheChannel_WhileTheAgentAnswers_StillEndsTheScreen()
    {
        var gate = new GrantGate();
        await using var app = await StartScreenAppAsync(gate);
        await using var agent = await ConnectScreenAsync(app);
        var (parent, _) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var screenId = await OpenScreenAsync(app, agent, parentId);

        var posting = ExtendAsync(app, screenId, parentId);
        var command = (await agent.ReceiveAsync())!.Value;
        await DropControlAsync(app, agent, parentId);
        gate.Forced["pc:screen"] = false;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, command.GetProperty("id").GetGuid()));

        using var refused = await posting.WaitAsync(FakeAgent.Patience, Ct);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((1, 1, 1));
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

    // ---- o canal não sobrevive à sessão que o autorizou ----

    private static readonly string[] OnlyTv = ["module:tv"];

    private static readonly string[] OnlyPc = ["module:pc"];

    private static Guid SessionOf(LoggedIn login) =>
        Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(login.AccessToken).GetClaim("sid").Value);

    private static async Task ExpectRevokedCloseAsync(FakeAgent agent, Guid sessionId)
    {
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("revoked");
    }

    /// <summary>
    /// Prova que o canal NÃO foi fechado pela API: o próximo aviso que o agente recebe é o fechamento pedido agora pelo dono
    /// (<c>requested</c>), e não um <c>revoked</c> antes dele. Sem esperar por "nada chegar" (que não prova nada).
    /// </summary>
    private static async Task ExpectStillOpenAsync(TransportApp app, FakeAgent agent, Guid sessionId)
    {
        using var close = await PostAsync(app, $"{sessionId}/close", null, app.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent, "a sessão seguia aberta para o dono");
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }

    private static async Task<Guid> OwnerIdAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.Where(a => a.Event == "pc_direct_opened").Select(a => a.UserId!.Value).FirstAsync(Ct);
    }

    [Fact]
    public async Task TheOffer_CarriesTheLifetimeOfTheAccessTokenThatAuthorizedIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var (_, offer) = await OpenAsync(app, agent);

        var lifetime = offer.GetProperty("body").GetProperty("maxLifetimeSeconds").GetInt32();
        lifetime.Should().BeInRange(60, 600, "o que resta do token de acesso (uns 10 min), não o teto de quando a claim some");
    }

    [Fact]
    public async Task LoggingOutTheSessionThatOpenedTheChannel_ClosesItAtOnce_WithTheRevokedReasonAndTheTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: app.Login.AccessToken);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectRevokedCloseAsync(agent, sessionId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task ARevocationThatFoundTheAgentOffline_IsRepeatedAsSoonAsItComesBack()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var first = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, first);
        var sessionId = answer.GetProperty("sessionId").GetGuid();
        // O canal direto sobrevive a uma queda curta da conexão do agente com a API: a revogação que acontece NESSE meio não pode se perder.
        await first.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: app.Login.AccessToken);
        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using (var db = app.App.Db())
        {
            (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(0, "o aviso não alcançou o agente");
        }

        await using var back = await ConnectDirectAsync(app);
        // O agente manda a lista de favoritos a cada conexão: é o sinal de que voltou.
        await back.SendTextAsync(back.Envelope("pc.apps.v1", new JsonObject
        {
            ["apps"] = new JsonArray(),
            ["at"] = "2026-11-01T14:00:00Z",
        }));

        await ExpectRevokedCloseAsync(back, sessionId);
        // A trilha é gravada logo depois do aviso (a mesma rotina): espera ela aparecer.
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await using var after = app.App.Db();
                return await after.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct) == 1;
            },
            "trilha do fechamento");
    }

    [Fact]
    public async Task LoggingOutAnotherSession_LeavesTheChannelAlone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var other = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);

        using var logout = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: other.AccessToken);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectStillOpenAsync(app, agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task ChangingThePassword_ClosesTheChannelsOfTheOtherSessions_ButNotTheOneThatChangedIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var changer = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);

        using var changed = await app.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/me/password",
            new { currentPassword = app.App.OwnerPassword, newPassword = "pw-" + Guid.NewGuid().ToString("N") },
            bearer: changer.AccessToken);

        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task ChangingThePasswordFromTheSessionThatOpenedTheChannel_KeepsTheChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);

        using var changed = await app.App.SendAsync(
            HttpMethod.Post, "/api/v1/identity/me/password",
            new { currentPassword = app.App.OwnerPassword, newPassword = "pw-" + Guid.NewGuid().ToString("N") },
            bearer: app.Login.AccessToken);

        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectStillOpenAsync(app, agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Theory]
    [InlineData(UserAccessChangeKind.AccountDisabled, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    [InlineData(UserAccessChangeKind.SessionsEnded, null)]
    public async Task TheListener_ClosesTheChannelWhenTheAccountIsDisabledTheModuleIsRemovedOrAllSessionsEnd(
        UserAccessChangeKind kind, string? module)
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var userId = await OwnerIdAsync(app);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(userId, kind, Module: module), Ct);
        }

        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task TheListener_IgnoresAnotherModule_AndAnotherPerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var userId = await OwnerIdAsync(app);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(userId, UserAccessChangeKind.ModuleRemoved, Module: "module:tv"), Ct);
            await listener.ChangedAsync(new UserAccessChange(Guid.NewGuid(), UserAccessChangeKind.AccountDisabled), Ct);
        }

        await ExpectStillOpenAsync(app, agent, answer.GetProperty("sessionId").GetGuid());
    }

    // ---- as mesmas mudanças de acesso, pelas rotas de verdade do Identity (não só pelo ouvinte) ----

    [Fact]
    public async Task SigningOutOfAllOtherSessions_ThroughTheRoute_ClosesTheirChannels_ButNotTheCurrentOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var keeper = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        using var revoked = await app.App.SendAsync(HttpMethod.Post, "/api/v1/identity/sessions/others/revoke", bearer: keeper.AccessToken);

        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task RevokingJustThatSession_ThroughTheRoute_ClosesItsChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var other = await app.App.LoginAsync();
        var (answer, _) = await OpenAsync(app, agent);
        var openingSession = SessionOf(app.Login);

        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/sessions/{openingSession}/revoke", bearer: other.AccessToken);

        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
    }

    /// <summary>O convidado pareia o PRÓPRIO PC (com o canal direto) e abre um canal com a sessão dele.</summary>
    private static Task<(FakeAgent Agent, GuestSession Guest, Guid ChannelId)> GuestWithChannelAsync(
        TransportApp app, string label, params string[] moreCapabilities) =>
        GuestWithChannelAsync(app, label, OnlyPc, moreCapabilities);

    /// <summary>O mesmo, com as permissões do convidado além de <c>module:tv</c> (a que deixa parear o próprio PC).</summary>
    private static async Task<(FakeAgent Agent, GuestSession Guest, Guid ChannelId)> GuestWithChannelAsync(
        TransportApp app, string label, string[] pcPermissions, params string[] moreCapabilities)
    {
        var guest = await app.App.NewGuestAsync(["module:tv", .. pcPermissions], label);
        await app.App.ConfirmWithPasswordAsync(guest);
        var started = await app.App.StartAsync($"PC de {label}");
        using var approved = await app.App.ApproveOwnRawAsync(guest.Login, new { userCode = started.UserCode, tvName = $"TV de {label}" });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var slug = credentials.GetProperty("agentId").GetString()!;
        var agent = await FakeAgent.ConnectAsync(app.Server, slug, credentials.GetProperty("deviceToken").GetString()!);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", ["transport.keepalive.v1", Control, Rtc, .. moreCapabilities]);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(slug)?.AgentVersion is not null, $"hello do PC de {label}");

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp }, guest.Login.AccessToken);
        await AnswerOfferAsync(agent);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (agent, guest, (await DevicesApp.JsonAsync(response)).GetProperty("sessionId").GetGuid());
    }

    [Fact]
    public async Task PausingTheGuest_ThroughTheRoute_ClosesTheChannelOfHisOwnPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Alice");
        await using var _ = agent;

        using var paused = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/pause", bearer: app.Login.AccessToken);

        paused.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, channel);
    }

    [Fact]
    public async Task RevokingTheGuest_ThroughTheRoute_ClosesTheChannelOfHisOwnPc()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Bruno");
        await using var _ = agent;

        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/revoke", bearer: app.Login.AccessToken);

        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, channel);
    }

    private static async Task AllowPermissionsChangeAsync(TransportApp app)
    {
        // A confirmação (passkey) da troca de permissões: gravada direto, como os outros testes do Identity fazem.
        var ownerId = Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject);
        await using var scope = app.App.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<UniOver.Modules.Identity.Persistence.IdentityDbContext>();
        db.StepUpConfirmations.Add(UniOver.Modules.Identity.Domain.StepUpConfirmation.Create(
            ownerId,
            SessionOf(app.Login),
            UniOver.Modules.Identity.Domain.StepUpActions.PermissionsChange,
            app.App.Time.GetUtcNow(),
            TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    [Fact]
    public async Task TakingTheModulePcAwayFromTheGuest_ThroughTheRoute_ClosesTheChannel()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Carla");
        await using var _ = agent;
        await AllowPermissionsChangeAsync(app);

        using var put = await app.App.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = OnlyTv },
            bearer: app.Login.AccessToken);

        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
        await ExpectRevokedCloseAsync(agent, channel);
    }

    [Fact]
    public async Task TakingAnotherModuleAwayFromTheGuest_LeavesTheChannelAlone()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var (agent, guest, channel) = await GuestWithChannelAsync(app, "Davi");
        await using var _ = agent;
        await AllowPermissionsChangeAsync(app);

        using var put = await app.App.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{guest.UserId}/permissions", new { permissions = OnlyPc },
            bearer: app.Login.AccessToken);

        put.StatusCode.Should().Be(HttpStatusCode.OK, await put.Content.ReadAsStringAsync(Ct));
        using var close = await PostAsync(app, $"{channel}/close", null, guest.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent, "a sessão seguia aberta para o convidado");
        var told = (await agent.ReceiveAsync())!.Value;
        told.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }

    // ---- a rodada de revisão: oferta perdida na corrida, piso do token, aviso depois do commit ----

    private static async Task ReplyToOfferAsync(FakeAgent agent, JsonElement offer)
    {
        var id = offer.GetProperty("id").GetGuid();
        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.answer.v1",
            new JsonObject { ["sessionId"] = offer.GetProperty("body").GetProperty("sessionId").GetGuid(), ["sdp"] = "ANSWER-SDP" },
            id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));
    }

    [Fact]
    public async Task AnOffer_WhoseSessionIsRevokedWhileItIsAnswered_Gets409_AndTheAgentIsToldToCloseItAgain()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var other = await app.App.LoginAsync();

        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        // A pessoa perde a sessão que pediu o canal enquanto o agente ainda atende a oferta.
        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/sessions/{SessionOf(app.Login)}/revoke", bearer: other.AccessToken);
        revoked.StatusCode.Should().BeOneOf(HttpStatusCode.NoContent, HttpStatusCode.OK);
        await ExpectRevokedCloseAsync(agent, sessionId);

        await ReplyToOfferAsync(agent, offer);
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/pc-direct-revoked");
        (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("ANSWER-SDP", "nada do canal chega a quem perdeu o acesso");
        await ExpectRevokedCloseAsync(agent, sessionId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(0);
    }

    // ---- o cancelamento da oferta: a limpeza não depende de a requisição sobreviver ----

    [Fact]
    public async Task AnOfferCancelledWhileTheAgentHasNotAnswered_LeavesTheRegistry_AndTheAgentIsToldToClose()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        using var cancelled = new CancellationTokenSource();

        // A página fechou enquanto o agente ainda decidia: a requisição cai com a sessão já registrada.
        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();
        registry.Get(sessionId, userId, negotiating: false).Should().NotBeNull("a sessão é registrada antes de a oferta sair");

        cancelled.Cancel();

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(sessionId, userId, negotiating: false).Should().BeNull("o cancelamento limpa o registro");
        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task AnOfferCancelledAfterTheAgentAccepted_LeavesTheRegistry_AndTheAgentIsToldToClose()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        // Um canal já aberto: o aviso `replaced` dele é a prova de que a API processou o aceite da oferta nova.
        var (first, _) = await OpenAsync(app, agent);
        var firstId = first.GetProperty("sessionId").GetGuid();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        using var cancelled = new CancellationTokenSource();

        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        // O agente aceita (cria o par) e a resposta SDP não vem: a API espera a folga do aceite quando a requisição cai.
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, offer.GetProperty("id").GetGuid()));
        var replaced = (await agent.ReceiveAsync())!.Value;
        replaced.GetProperty("body").GetProperty("sessionId").GetGuid().Should().Be(firstId, "o aceite já foi processado");

        cancelled.Cancel();

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(sessionId, userId, negotiating: false).Should().BeNull("o canal que o app nunca recebeu não fica no registro");
        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task AnOfferCancelledAsTheAnswerArrives_NeverReturnsTheChannel_AndRecordsItsClose()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        using var cancelled = new CancellationTokenSource();

        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        // A requisição cai no mesmo instante em que a resposta chega: o canal não pode ser devolvido a quem já não espera.
        cancelled.Cancel();
        await ReplyToOfferAsync(agent, offer);

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(sessionId, userId, negotiating: false).Should().BeNull();
        await ExpectRevokedCloseAsync(agent, sessionId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(0);
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1, "o canal removido pelo cancelamento deixa o fechamento na trilha");
    }

    [Fact]
    public async Task AnOfferCancelledRightAfterTheTrailIsSaved_NeverReturnsTheChannel_AndRecordsItsClose()
    {
        using var cancelled = new CancellationTokenSource();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<UniOver.Modules.Devices.Persistence.DevicesDbContext>(
                builder => builder.AddInterceptors(new CancelOnOpenedTrailInterceptor(cancelled, afterSave: true))),
        });
        await using var agent = await ConnectDirectAsync(app);
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();

        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        // A requisição cai depois de a trilha de abertura ser gravada e antes de a resposta sair: ninguém recebe o canal.
        await ReplyToOfferAsync(agent, offer);

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(sessionId, userId, negotiating: false).Should().BeNull("o canal que o app nunca recebeu não fica no registro");
        await ExpectRevokedCloseAsync(agent, sessionId);
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(1, "a abertura já estava gravada");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1, "o fechamento fecha a trilha da abertura");
    }

    [Fact]
    public async Task AnOfferCancelledWhileThePreviousCloseIsSaved_StillRecordsTheCloseOfBothChannels()
    {
        using var cancelled = new CancellationTokenSource();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<UniOver.Modules.Devices.Persistence.DevicesDbContext>(
                builder => builder.AddInterceptors(new CancelOnClosedTrailInterceptor(cancelled))),
        });
        await using var agent = await ConnectDirectAsync(app);
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        var (first, _) = await OpenAsync(app, agent);
        var firstId = first.GetProperty("sessionId").GetGuid();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();

        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = (await agent.ReceiveAsync())!.Value;
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        // O agente aceita: a API tira o canal anterior do registro e a requisição cai ao gravar o fechamento dele.
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1", new JsonObject { ["ok"] = true }, offer.GetProperty("id").GetGuid()));

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(firstId, userId, negotiating: false).Should().BeNull("o canal anterior já saiu do registro");
        registry.Get(sessionId, userId, negotiating: false).Should().BeNull();
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_opened", Ct)).Should().Be(1, "só a abertura do primeiro canal");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct))
            .Should().Be(2, "o fechamento do canal anterior não se recupera depois, e o da oferta cancelada fecha a trilha dela");
    }

    [Fact]
    public async Task AScreenOfferCancelledOnTheWay_LogsTheReason_WithoutSdpOrToken()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenReconcilingAsync(app);
        var (parent, parentOffer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();

        // Fora de um pedido HTTP o leitor não vê o aparelho; o contexto fabricado é o do login que abriu o canal pai.
        var family = SessionOf(app.Login);
        var accessor = app.App.Services.GetRequiredService<Microsoft.AspNetCore.Http.IHttpContextAccessor>();
        accessor.HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext
        {
            User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(
                [new System.Security.Claims.Claim(UniOverAuth.SessionClaim, family.ToString())], authenticationType: "Test")),
        };

        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        using var cancelled = new CancellationTokenSource();

        var offering = handler.OfferAsync(
            userId, true, family, TimeSpan.FromMinutes(10),
            new PcRtcOfferRequest(FakeSdp, ScreenScopes, ParentSessionId: parentId),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = (await agent.ReceiveAsync())!.Value;
        var screenId = ScreenIdOf(offer);

        cancelled.Cancel();

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(screenId, userId, negotiating: false, sessionFamily: family).Should().BeNull();
        await ExpectRevokedCloseAsync(agent, screenId);
        (await ScreenTrailAsync(app)).Should().Be((0, 1, 0), "a tela cancelada deixa o fechamento na trilha, sem abertura");
        ExpectScreenRefusalLogged(app, "cancelled", parentId, screenId, SecretsOf(parent, parentOffer, offer));
        accessor.HttpContext = null;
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

    private static Task<Guid> OwnerIdAsyncFromToken(TransportApp app) =>
        Task.FromResult(Guid.Parse(new Microsoft.IdentityModel.JsonWebTokens.JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).Subject));

    [Fact]
    public async Task TheListener_KeepsInTheRegistryWhatTheCloseDidNotReach_AndNeverThrows()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);
        var reached = answer.GetProperty("sessionId").GetGuid();
        var userId = await OwnerIdAsyncFromToken(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        var unreachable = registry.Open(userId, Guid.NewGuid(), "pc-fora-do-ar");

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            var act = () => listener.ChangedAsync(new UserAccessChange(userId, UserAccessChangeKind.AccountDisabled), Ct);
            await act.Should().NotThrowAsync();
        }

        await ExpectRevokedCloseAsync(agent, reached);
        registry.Get(reached, userId, negotiating: false).Should().BeNull("o aviso saiu: sai do registro");
        registry.Get(unreachable.Id, userId, negotiating: false).Should().NotBeNull("o aviso não o alcançou: a sessão fica");
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_direct_closed", Ct)).Should().Be(1, "só a que foi avisada entra na trilha");
    }

    private sealed class AccessProbe : IUserAccessListener
    {
        private int _calls;

        public string Connection { get; set; } = string.Empty;

        public int Calls => Volatile.Read(ref _calls);

        public bool? FamilyLockFree { get; private set; }

        public long? ActiveTokensOfFamily { get; private set; }

        public async Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
        {
            if (change.Kind != UserAccessChangeKind.SessionEnded || change.SessionId is not { } family)
            {
                return;
            }

            // Uma conexão nova, como a de qualquer outra requisição: só vê o que já foi gravado, e a trava da família só está livre
            // se a transação que revogou já acabou.
            await using var connection = new Npgsql.NpgsqlConnection(Connection);
            await connection.OpenAsync(cancellationToken);
            await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
            await using var command = new Npgsql.NpgsqlCommand(
                "SELECT pg_try_advisory_xact_lock(hashtextextended(@key, 0)), "
                + "(SELECT count(*) FROM identity.refresh_tokens WHERE family_id = @family AND revoked_at IS NULL)",
                connection,
                transaction);
            command.Parameters.AddWithValue("key", family.ToString("N"));
            command.Parameters.AddWithValue("family", family);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            await reader.ReadAsync(cancellationToken);
            FamilyLockFree = reader.GetBoolean(0);
            ActiveTokensOfFamily = reader.GetInt64(1);
            Interlocked.Increment(ref _calls);
        }
    }

    [Fact]
    public async Task AReusedRefreshToken_ClosesTheChannel_OnlyAfterTheCommit_AndOutsideTheFamilyLock()
    {
        var probe = new AccessProbe();
        await using var app = await TransportApp.StartAsync(
            postgres, new DevicesAppOptions { ConfigureServices = services => services.AddSingleton<IUserAccessListener>(probe) });
        probe.Connection = app.App.Database.OwnerConnection;
        await using var agent = await ConnectDirectAsync(app);
        var (answer, _) = await OpenAsync(app, agent);

        // Rotaciona uma vez e reapresenta o token antigo depois da folga de reuso: a família inteira cai.
        using var rotated = await app.App.RefreshRawAsync(app.Login.RefreshSecret);
        rotated.StatusCode.Should().Be(HttpStatusCode.OK);
        app.App.Time.Advance(TimeSpan.FromSeconds(4));
        using var replay = await app.App.RefreshRawAsync(app.Login.RefreshSecret);
        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        await ExpectRevokedCloseAsync(agent, answer.GetProperty("sessionId").GetGuid());
        probe.Calls.Should().Be(1);
        probe.FamilyLockFree.Should().BeTrue("o aviso corre depois do commit, sem a trava da família");
        probe.ActiveTokensOfFamily.Should().Be(0, "a revogação já estava gravada quando o aviso saiu");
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

    // ---- o motivo da tela recusada no registro ----

    [Theory]
    [InlineData("flag_off", "screen_disabled", HttpStatusCode.Forbidden)]
    [InlineData("no_screen_permission", "screen_permission_missing", HttpStatusCode.Forbidden)]
    [InlineData("no_pc_permission", "pc_permission_missing", HttpStatusCode.Forbidden)]
    [InlineData("denied", "device_denied", HttpStatusCode.Forbidden)]
    [InlineData("pending", "device_pending", HttpStatusCode.Forbidden)]
    [InlineData("unknown_parent", "parent_not_open", HttpStatusCode.Forbidden)]
    [InlineData("mixed_request", "invalid_request", HttpStatusCode.BadRequest)]
    public async Task ScreenRefusedByTheApi_LogsTheReason_WithoutSdpOrTicket(string path, string reason, HttpStatusCode status)
    {
        var gate = new GrantGate();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            PcScreen = path != "flag_off",
            ConfigureServices = services => services.AddSingleton<IAccessGrants>(
                provider => new GatedGrants(provider.GetRequiredService<AccessGrantsService>(), gate)),
        });
        await using var agent = await ConnectScreenReconcilingAsync(app);
        var (parent, parentOffer) = await OpenAsync(app, agent);
        var parentId = path == "unknown_parent" ? Guid.CreateVersion7() : parent.GetProperty("sessionId").GetGuid();
        switch (path)
        {
            case "no_screen_permission":
                gate.Forced["pc:screen"] = false;
                break;
            case "no_pc_permission":
                gate.Forced["module:pc"] = false;
                break;
            case "denied" or "pending":
                app.App.Services.GetRequiredService<PcDeviceStates>()
                    .Set(app.Agent.Slug, parentOffer.GetProperty("deviceId").GetString()!, path);
                break;
        }

        string[] scopes = path == "mixed_request" ? ["screen", "pc"] : ScreenScopes;
        using var response = await PostAsync(app, "offer", new { sdp = FakeSdp, scopes, parentSessionId = parentId });

        response.StatusCode.Should().Be(status);
        ExpectScreenRefusalLogged(app, reason, parentId, secrets: SecretsOf(parent, parentOffer));
    }

    [Theory]
    [InlineData("no_pc", "pc_unavailable", HttpStatusCode.Conflict)]
    [InlineData("offline", "agent_offline", HttpStatusCode.ServiceUnavailable)]
    [InlineData("no_direct", "direct_unsupported", HttpStatusCode.Conflict)]
    [InlineData("no_screen", "screen_unsupported", HttpStatusCode.Conflict)]
    [InlineData("no_device_approval", "device_approval_unsupported", HttpStatusCode.Forbidden)]
    public async Task ScreenRefusedForTheStateOfThePc_LogsTheReason(string path, string reason, HttpStatusCode status)
    {
        await using var app = await StartScreenAppAsync();
        string[] capabilities = path switch
        {
            "no_pc" => ["transport.keepalive.v1", "tv.remote"],
            "no_direct" => ["transport.keepalive.v1", Control],
            "no_screen" => ["transport.keepalive.v1", Control, Rtc, "pc.device.v1"],
            "no_device_approval" => ["transport.keepalive.v1", Control, Rtc, "pc.screen.v1"],
            _ => ["transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1"],
        };
        await using var agent = await ConnectAsync(app, capabilities);
        if (path == "offline")
        {
            await agent.DisposeAsync();
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda registrada");
        }

        var parentId = Guid.CreateVersion7();
        using var response = await PostAsync(app, "offer", ScreenRequest(parentId));

        response.StatusCode.Should().Be(status);
        ExpectScreenRefusalLogged(app, reason, parentId);
    }

    [Fact]
    public async Task ScreenRefusedForAGuestWithoutAPcOfHisOwn_LogsThatThePcIsUnavailable()
    {
        await using var app = await StartScreenAppAsync();
        var guest = await GuestSeed.CreateGuestAsync(
            app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", [.. AccessPermissions.Grantable]);
        var parentId = Guid.CreateVersion7();

        using var response = await PostAsync(app, "offer", ScreenRequest(parentId), guest.Login.AccessToken);

        await ExpectProblemAsync(response, HttpStatusCode.Conflict, "pc-unavailable");
        ExpectScreenRefusalLogged(app, "pc_unavailable", parentId, secrets: guest.Login.AccessToken);
    }

    /// <summary>As recusas que a rota não deixa chegar (a validação ou a autenticação respondem antes): a conferência do próprio handler.</summary>
    [Theory]
    [InlineData("expiring", "token_expiring")]
    [InlineData("mixed", "mixed_scopes")]
    [InlineData("no_parent", "parent_missing")]
    public async Task ScreenRefusedByTheHandlerItself_LogsTheReason(string path, string reason)
    {
        await using var app = await StartScreenAppAsync();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        var parentId = Guid.CreateVersion7();
        var request = new PcRtcOfferRequest(
            FakeSdp,
            path == "mixed" ? ["screen", "pc"] : ScreenScopes,
            ParentSessionId: path == "no_parent" ? null : parentId);

        await handler.OfferAsync(
            Guid.NewGuid(), true, Guid.NewGuid(), TimeSpan.FromSeconds(path == "expiring" ? 59 : 600), request,
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), Ct);

        ExpectScreenRefusalLogged(app, reason, path == "no_parent" ? null : parentId);
    }

    [Fact]
    public async Task ScreenWithoutTheDeviceOfTheLogin_LogsTheReason()
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenAsync(app);
        var ownerId = await OwnerIdAsyncFromToken(app);
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        var parentId = Guid.CreateVersion7();

        // Fora de um pedido HTTP não há login corrente, logo não há aparelho.
        await handler.OfferAsync(
            ownerId, true, Guid.NewGuid(), TimeSpan.FromSeconds(600),
            new PcRtcOfferRequest(FakeSdp, ScreenScopes, ParentSessionId: parentId),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), Ct);

        ExpectScreenRefusalLogged(app, "device_id_missing", parentId);
    }

    [Theory]
    [InlineData("rtc_unavailable", "agent:rtc_unavailable")]
    [InlineData("rtc_failed", "agent:rtc_failed")]
    [InlineData("rtc_closed", "agent:rtc_closed")]
    [InlineData("device_unknown", "agent:device_unknown")]
    [InlineData("a=fingerprint 192.168.0.9", "agent:other")]
    public async Task ScreenRefusedByTheAgent_LogsOnlyAKnownCode(string code, string reason)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenReconcilingAsync(app);
        var (parent, parentOffer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        var offer = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject { ["code"] = code, ["message"] = "texto livre do agente" },
        }, offer.GetProperty("id").GetGuid()));
        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.IsSuccessStatusCode.Should().BeFalse();
        ExpectScreenRefusalLogged(app, reason, parentId, ScreenIdOf(offer), SecretsOf(parent, parentOffer, offer));
    }

    [Theory]
    [InlineData(false, "gateway:agent_timeout")]
    [InlineData(true, "answer_timeout")]
    public async Task ScreenWithoutTheReplyOfTheAgent_LogsTheReason(bool acknowledged, string reason)
    {
        await using var app = await StartScreenAppAsync();
        await using var agent = await ConnectScreenReconcilingAsync(app);
        var (parent, parentOffer) = await OpenAsync(app, agent);
        var parentId = parent.GetProperty("sessionId").GetGuid();

        var posting = PostAsync(app, "offer", ScreenRequest(parentId));
        var offer = (await agent.ReceiveAsync())!.Value;
        if (acknowledged)
        {
            // O resultado chega sem a resposta SDP antes dele.
            await agent.SendTextAsync(agent.Envelope(
                "command.result.v1", new JsonObject { ["ok"] = true }, offer.GetProperty("id").GetGuid()));
        }

        for (var i = 0; i < 100 && !posting.IsCompleted; i++)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.Delay(TimeSpan.FromMilliseconds(30), Ct);
        }

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        ExpectScreenRefusalLogged(app, reason, parentId, ScreenIdOf(offer), SecretsOf(parent, parentOffer, offer));
    }

    private static Task<FakeAgent> ConnectScreenReconcilingAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, "pc.device.v1", "pc.screen.v1", Reconcile);

    private static Guid ScreenIdOf(JsonElement offer) => offer.GetProperty("body").GetProperty("sessionId").GetGuid();

    /// <summary>O token e o bilhete do canal de controle e, quando houve, o token da oferta de tela.</summary>
    private static string[] SecretsOf(JsonElement parent, JsonElement parentOffer, JsonElement? screenOffer = null)
    {
        List<string> secrets =
        [
            parent.GetProperty("token").GetString()!,
            parentOffer.GetProperty("body").GetProperty("ticket").GetString()!,
        ];
        if (screenOffer is { } offer)
        {
            secrets.Add(offer.GetProperty("body").GetProperty("token").GetString()!);
        }

        return [.. secrets];
    }

    private static List<string> ScreenRefusalLines(TransportApp app) =>
        [.. app.App.Logs.Lines.Where(line => line.Contains("Oferta da tela recusada", StringComparison.Ordinal))];

    /// <summary>Uma linha só, com o motivo e os ids curtos; e nada do que passou pela sinalização em linha nenhuma do registro.</summary>
    private static void ExpectScreenRefusalLogged(
        TransportApp app, string reason, Guid? parentId, Guid? screenId = null, params string[] secrets)
    {
        static string Short(Guid? id) => id?.ToString("N")[..8] ?? "-";

        var line = ScreenRefusalLines(app).Should().ContainSingle().Subject;
        line.Should().StartWith("Warning ").And.Contain(
            $"Oferta da tela recusada em /api/v1/pc/rtc/offer: motivo {reason}; sessão {Short(screenId)}; canal do PC {Short(parentId)}.");
        line.Should().NotContainAny("127.0.0.1", "192.168.0.9", "texto livre");
        var everything = string.Join('\n', app.App.Logs.Lines);
        everything.Should().NotContain("a=fingerprint").And.NotContain("ANSWER-SDP");
        foreach (var secret in secrets)
        {
            everything.Should().NotContain(secret);
        }
    }

    // ---- reconciliar o canal que o agente segurou (a API pode ter reiniciado e perdido o registro) ----

    private const string Reconcile = "pc.rtc.reconcile.v1";

    private static Task<FakeAgent> ConnectReconcilingAsync(TransportApp app) =>
        ConnectAsync(app, "transport.keepalive.v1", Control, Rtc, Reconcile);

    private static Task SendReconcileAsync(FakeAgent agent, Guid sessionId, string ticket) =>
        agent.SendTextAsync(agent.Envelope(
            Reconcile,
            new JsonObject
            {
                ["sessions"] = new JsonArray(new JsonObject { ["sessionId"] = sessionId, ["ticket"] = ticket }),
            }));

    /// <summary>Fecha o canal aberto agora (a pedido do dono) e consome o aviso, para o próximo ser o do que se quer provar.</summary>
    private static async Task CloseOpenChannelAsync(TransportApp app, FakeAgent agent, Guid sessionId)
    {
        using var closed = await PostAsync(app, $"{sessionId}/close", null);
        closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
    }

    [Fact]
    public async Task TheOffer_CarriesTheSignedTicket_OnlyToAnAgentThatDeclaresTheReconcile()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var reconciling = await ConnectReconcilingAsync(app);

        var (_, withTicket) = await OpenAsync(app, reconciling);

        var body = withTicket.GetProperty("body");
        body.GetProperty("ticket").GetString().Should().MatchRegex(@"^[A-Za-z0-9_-]{16,900}\.[A-Za-z0-9_-]{43}$");
        body.TryGetProperty("userId", out _).Should().BeFalse("o agente não recebe nada além do bilhete opaco");
    }

    [Fact]
    public async Task TheOffer_NeverCarriesTheTicket_ToAnAgentThatDoesNotDeclareTheReconcile()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);

        var (_, offer) = await OpenAsync(app, agent);

        offer.GetProperty("body").TryGetProperty("ticket", out _).Should().BeFalse("o esquema da oferta de um agente anterior é fechado");
    }

    [Fact]
    public async Task AnAgentThatReconnectsWithTheTicketOfItsOpenChannel_GetsItConfirmed_AndARevocationThenFindsIt()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectReconcilingAsync(app);
        var (answer, offer) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();

        await SendReconcileAsync(agent, sessionId, offer.GetProperty("body").GetProperty("ticket").GetString()!);

        var confirmed = (await agent.ReceiveAsync())!.Value;
        confirmed.GetProperty("type").GetString().Should().Be("pc.rtc.reconciled.v1");
        confirmed.GetProperty("body").GetProperty("sessionIds").EnumerateArray().Select(i => i.GetGuid()).Should().Equal(sessionId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(await OwnerIdAsync(app), UserAccessChangeKind.AccountDisabled), Ct);
        }

        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task ATicketThatWasAlteredOrIsNotTheApis_IsClosedAsRevoked_AndNeverConfirmed()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectReconcilingAsync(app);
        var (answer, offer) = await OpenAsync(app, agent);
        var sessionId = answer.GetProperty("sessionId").GetGuid();
        var ticket = offer.GetProperty("body").GetProperty("ticket").GetString()!;
        var forged = ticket[..20] + (ticket[20] == 'A' ? "B" : "A") + ticket[21..];

        await SendReconcileAsync(agent, sessionId, forged);

        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task AChannelTheApiAlreadyClosed_IsNotResurrectedByTheAgentThatStillHoldsItsTicket()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectReconcilingAsync(app);
        var (opened, offer) = await OpenAsync(app, agent);
        var sessionId = opened.GetProperty("sessionId").GetGuid();
        await CloseOpenChannelAsync(app, agent, sessionId);

        await SendReconcileAsync(agent, sessionId, offer.GetProperty("body").GetProperty("ticket").GetString()!);

        await ExpectRevokedCloseAsync(agent, sessionId);
    }

    [Fact]
    public async Task AReconcileFromAConnectionThatDidNotDeclareTheCapability_IsIgnored()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectDirectAsync(app);
        var (opened, _) = await OpenAsync(app, agent);
        var sessionId = opened.GetProperty("sessionId").GetGuid();

        await SendReconcileAsync(agent, sessionId, new string('a', 20) + "." + new string('b', 43));

        // Nenhuma resposta: a próxima coisa que o agente recebe é o fechamento pedido agora pelo dono, não um revoked.
        await ExpectStillOpenAsync(app, agent, sessionId);
    }
}
