using System.Net;
using AwesomeAssertions;
using UniOver.BuildingBlocks.Messaging;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTvTests
{
    // ---- um convidado nunca derruba o canal de quem usa o PC ----

    [Fact]
    public async Task AGuest_CannotTakeTheChannelOfTheOwner_AndTheOwnerTakesTheChannelOfAGuest()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        var tvId = await SeedTvAsync(app, guest.UserId);

        // O dono usa o PC: o convidado, que só quer a TV, recebe "ocupado" e segue pela nuvem (nada vai ao agente).
        var (ownerOffer, _) = await OfferAsync(app, agent, new { sdp = FakeSdp });
        using (ownerOffer)
        {
            ownerOffer.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var busy = await PostAsync(app, "offer", new { sdp = FakeSdp, scopes = TvOnly, tvId }, guest.Login.AccessToken);
        busy.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(busy)).GetProperty("type").GetString().Should().EndWith("/pc-direct-busy");

        // O dono fecha o dele; o convidado agora abre o canal da TV; e o dono, voltando ao PC, o toma (o convidado cai para a nuvem).
        var sessions = app.App.Services.GetRequiredService<PcRtcSessions>();
        var ownerSession = sessions.ForAgent(app.Agent.Slug).Single();
        using (var closed = await PostAsync(app, $"{ownerSession.Id}/close", null))
        {
            closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await agent.ReceiveAsync())!.Value.GetProperty("body").GetProperty("reason").GetString().Should().Be("requested");
        var (guestOffer, _) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = TvOnly, tvId }, guest.Login.AccessToken);
        using (guestOffer)
        {
            guestOffer.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var guestSession = sessions.ForAgent(app.Agent.Slug).Single();
        var posting = PostAsync(app, "offer", new { sdp = FakeSdp });
        await AnswerOfferAsync(agent);
        await ExpectCloseAsync(agent, guestSession.Id, "replaced");
        using var taken = await posting.WaitAsync(FakeAgent.Patience, Ct);
        taken.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    // ---- perder o acesso fecha ou rebaixa ----

    [Fact]
    public async Task RemovingTheGuestFromTheTv_ClosesItsTvOnlyChannel_AsRevoked_AndOnlyItsOwn()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        var tvId = await SeedTvAsync(app, guest.UserId);
        var (opened, _) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = TvOnly, tvId }, guest.Login.AccessToken);
        Guid sessionId;
        using (opened)
        {
            sessionId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        }

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var handler = scope.ServiceProvider.GetRequiredService<IIntegrationEventHandler<TvDirectAccessRemoved>>();
            // Outra pessoa: nada acontece. A entrega é "pelo menos uma vez": repetir o mesmo evento não fecha de novo.
            await handler.HandleAsync(new TvDirectAccessRemoved(IdGenerator.NewId(), DateTimeOffset.UtcNow, app.Agent.Slug, [Guid.NewGuid()]), Ct);
            var removed = new TvDirectAccessRemoved(IdGenerator.NewId(), DateTimeOffset.UtcNow, app.Agent.Slug, [guest.UserId]);
            await handler.HandleAsync(removed, Ct);
            await handler.HandleAsync(removed, Ct);
        }

        await ExpectCloseAsync(agent, sessionId, "revoked");
    }

    [Fact]
    public async Task LosingTheTvControl_OfAChannelWithBothScopes_ReopensItWithWhatRemained_NotRevoked()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var (opened, _) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = PcAndTv, tvId });
        Guid sessionId;
        using (opened)
        {
            sessionId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        }

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(OwnerIdOf(app), UserAccessChangeKind.PermissionRemoved, Permission: "tv:control"), Ct);
        }

        await ExpectCloseAsync(agent, sessionId, "rescoped");
    }

    [Fact]
    public async Task LosingTheModulePc_DoesNotCloseATvOnlyChannel()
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

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var listener = scope.ServiceProvider.GetServices<IUserAccessListener>().OfType<PcRtcAccessListener>().Single();
            await listener.ChangedAsync(new UserAccessChange(OwnerIdOf(app), UserAccessChangeKind.ModuleRemoved, Module: "module:pc"), Ct);
        }

        // O próximo aviso é o fechamento pedido agora, e não um `revoked` antes dele.
        using var close = await PostAsync(app, $"{sessionId}/close", null);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await ExpectCloseAsync(agent, sessionId, "requested");
    }
}
