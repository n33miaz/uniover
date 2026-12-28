using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTests
{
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
}
