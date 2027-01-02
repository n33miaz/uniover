using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Tv;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Tv.Adapters;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTvTests
{
    // ---- a trilha da TV pela outbox do Devices: durável e uma vez só ----

    private static async Task<Guid> OpenTvChannelAsync(TransportApp app, FakeAgent agent, Guid tvId)
    {
        var (opened, _) = await OfferAsync(app, agent, new { sdp = FakeSdp, scopes = TvOnly, tvId });
        using (opened)
        {
            opened.StatusCode.Should().Be(HttpStatusCode.OK);
            return (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        }
    }

    private static async Task<List<OutboxMessage>> DirectUsesAsync(TransportApp app)
    {
        await using var devices = DevicesApp.CreateContext(app.App.Database.OwnerConnection);
        return await devices.Set<OutboxMessage>().AsNoTracking()
            .Where(m => m.Type == TvDirectUsed.EventType).OrderBy(m => m.CreatedAt).ToListAsync(Ct);
    }

    private static async Task<int> ChannelTrailAsync(TransportApp app, string pairingEvent)
    {
        await using var devices = DevicesApp.CreateContext(app.App.Database.OwnerConnection);
        return await devices.PairingAudit.CountAsync(a => a.Event == pairingEvent && a.UserId == OwnerIdOf(app), Ct);
    }

    private static async Task<List<(string Command, string? Detail)>> TvTrailAsync(TransportApp app, Guid tvId)
    {
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        return (await tvs.CommandAudit.AsNoTracking().Where(a => a.TvId == tvId).ToListAsync(Ct)).Select(a => (a.Command, a.Detail)).ToList();
    }

    [Fact]
    public async Task OpeningATvChannel_LeavesTheTvUseInTheDevicesOutbox_BeforeAnswering()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);

        await OpenTvChannelAsync(app, agent, tvId);

        // O tipo vai como texto: é o nome gravado nas linhas da outbox e lido pelo assinante da TV, e trocá-lo deixaria as linhas
        // pendentes sem dono. Logo após a resposta, sem esperar nenhuma fila: a abertura já está no banco, junto com a trilha do canal.
        await using var devices = DevicesApp.CreateContext(app.App.Database.OwnerConnection);
        var uses = await devices.Set<OutboxMessage>().AsNoTracking()
            .Where(m => m.Type == "devices.tv-direct-used.v1").ToListAsync(Ct);
        uses.Should().ContainSingle("a abertura do canal com o escopo da TV sai pela outbox do Devices, durável")
            .Which.Payload.Should().Contain(tvId.ToString());
        (await ChannelTrailAsync(app, PairingEvents.PcDirectOpened)).Should().Be(1);
    }

    [Fact]
    public async Task AnOfferCancelledWhileTheOpeningIsSaved_LeavesNoOpeningTrailNorTvUse_ButRecordsTheClose()
    {
        using var cancelled = new CancellationTokenSource();
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<UniOver.Modules.Devices.Persistence.DevicesDbContext>(
                builder => builder.AddInterceptors(new CancelOnOpenedTrailInterceptor(cancelled, afterSave: false))),
        });
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var userId = OwnerIdOf(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();

        // A requisição cai quando a abertura (a trilha do canal e o aviso da TV) está sendo gravada: nada disso chegou ao banco.
        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp, TvOnly, tvId),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var offer = await AnswerOfferAsync(agent);
        var sessionId = offer.GetProperty("body").GetProperty("sessionId").GetGuid();

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(sessionId, userId, negotiating: false).Should().BeNull();
        await ExpectCloseAsync(agent, sessionId, "revoked");

        // A limpeza grava o fechamento, e só ele: a abertura que não foi gravada não pode sair junto, pendente, na mesma gravação.
        (await ChannelTrailAsync(app, PairingEvents.PcDirectClosed)).Should().Be(1);
        (await ChannelTrailAsync(app, PairingEvents.PcDirectOpened)).Should().Be(0, "o canal nunca chegou ao app");
        (await DirectUsesAsync(app)).Should().BeEmpty("o uso da TV de um canal nunca entregue não vai para a outbox");
    }

    [Fact]
    public async Task AnOfferCancelledWhileItIsRepeatedForTheTvOnly_ClosesAndRecordsOnlyTheRepeatedOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var userId = OwnerIdOf(app);
        var registry = app.App.Services.GetRequiredService<PcRtcSessions>();
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();
        using var cancelled = new CancellationTokenSource();

        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp, PcAndTv, tvId),
            new UniOver.Modules.Devices.Security.ClientInfo(null, null), cancelled.Token);
        var first = (await agent.ReceiveAsync())!.Value;
        var firstId = first.GetProperty("body").GetProperty("sessionId").GetGuid();
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject { ["code"] = "device_pending", ["message"] = "texto livre do agente" },
        }, first.GetProperty("id").GetGuid()));
        var second = (await agent.ReceiveAsync())!.Value;
        var secondId = second.GetProperty("body").GetProperty("sessionId").GetGuid();
        second.GetProperty("body").GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("tv");

        // A requisição cai com a oferta repetida ainda sem resposta: a primeira já saiu na recusa e não é fechada outra vez.
        cancelled.Cancel();

        await FluentActions.Awaiting(() => offering).Should().ThrowAsync<OperationCanceledException>();
        registry.Get(firstId, userId, negotiating: false).Should().BeNull("a recusa do agente já a tirou do registro");
        registry.Get(secondId, userId, negotiating: false).Should().BeNull("o cancelamento limpa a oferta repetida");
        await ExpectCloseAsync(agent, secondId, "revoked");
        (await ChannelTrailAsync(app, PairingEvents.PcDirectClosed)).Should().Be(1, "só a oferta repetida deixa o fechamento na trilha");
        (await ChannelTrailAsync(app, PairingEvents.PcDirectOpened)).Should().Be(0, "o canal nunca chegou ao app");
    }

    [Fact]
    public async Task TheOpening_GoesToTheDevicesOutbox_WithTheChannelTrail_AndTheConsumerWritesItToTheTvTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);

        await OpenTvChannelAsync(app, agent, tvId);

        // As duas linhas do Devices saem do mesmo SaveChanges: a trilha do canal e o aviso para a TV.
        (await ChannelTrailAsync(app, PairingEvents.PcDirectOpened)).Should().Be(1);
        var outbox = (await DirectUsesAsync(app)).Should().ContainSingle().Subject;
        var published = JsonSerializer.Deserialize<TvDirectUsed>(outbox.Payload, EventJson)!;
        published.Id.Should().Be(outbox.Id, "o id da linha da outbox é o id do evento, a chave do inbox da TV");
        published.TvId.Should().Be(tvId);
        published.Reason.Should().Be(TvDirectUsed.OpenedReason);

        await TransportApp.WaitUntilAsync(async () =>
        {
            await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
            return await tvs.Set<InboxMessage>().AnyAsync(m => m.EventId == outbox.Id && m.Consumer == TvDirectUsedHandler.Consumer, Ct);
        }, "o evento aplicado pelo assinante da TV");

        (await TvTrailAsync(app, tvId)).Should().ContainSingle().Which.Should().Be(("tv.key", "via=direct opened"));
        await using var tvDb = TvApp.CreateContext(app.App.Database.OwnerConnection);
        (await tvDb.CommandAudit.SingleAsync(a => a.TvId == tvId, Ct)).OccurredAt.Should().Be(published.OccurredAt);
    }

    [Fact]
    public async Task TheOpening_TruncatesTheClientIpAndUserAgent_BeforeTheOutboxPayload()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var userId = OwnerIdOf(app);
        await using var scope = app.App.Services.CreateAsyncScope();
        var handler = scope.ServiceProvider.GetRequiredService<PcRtcHandler>();

        var offering = handler.OfferAsync(
            userId, true, null, TimeSpan.FromMinutes(10), new PcRtcOfferRequest(FakeSdp, TvOnly, tvId),
            new UniOver.Modules.Devices.Security.ClientInfo(new string('1', 100), new string('u', 1000)), Ct);
        await AnswerOfferAsync(agent);
        await offering.WaitAsync(FakeAgent.Patience, Ct);

        var outbox = (await DirectUsesAsync(app)).Should().ContainSingle().Subject;
        var published = JsonSerializer.Deserialize<TvDirectUsed>(outbox.Payload, EventJson)!;
        published.Ip.Should().HaveLength(AuditText.IpMax);
        published.UserAgent.Should().HaveLength(AuditText.UserAgentMax);
    }

    [Fact]
    public async Task TheClosingSum_AndTheChannelTrail_AreOneTransaction_ARollbackLeavesNeither()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var sessionId = await OpenTvChannelAsync(app, agent, tvId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<UniOver.Modules.Devices.Persistence.DevicesDbContext>();
            await using var transaction = await db.Database.BeginTransactionAsync(Ct);
            await scope.ServiceProvider.GetRequiredService<PcRtcClosures>()
                .AgentClosedAsync(app.Agent.Slug, sessionId, "idle", 5, 1, Ct);
            await transaction.RollbackAsync(Ct);
        }

        (await ChannelTrailAsync(app, PairingEvents.PcDirectClosed)).Should().Be(0);
        (await DirectUsesAsync(app)).Should().ContainSingle("só o aviso da abertura: o da soma voltou atrás junto com a trilha do canal")
            .Which.Payload.Should().Contain(TvDirectUsed.OpenedReason);
    }

    [Fact]
    public async Task TheOutboxDeliveringTheSumAgain_DoesNotDuplicateTheTvTrail()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var tvId = await SeedTvAsync(app);
        var sessionId = await OpenTvChannelAsync(app, agent, tvId);

        await agent.SendTextAsync(agent.Envelope(
            "pc.rtc.closed.v1",
            new JsonObject { ["sessionId"] = sessionId, ["reason"] = "idle", ["tvKeys"] = 11, ["tvTexts"] = 3 }));
        await TransportApp.WaitUntilAsync(async () =>
            (await DirectUsesAsync(app)).Count == 2 && (await DirectUsesAsync(app)).All(m => m.ProcessedAt is not null),
            "a abertura e a soma entregues pela outbox");
        var before = await TvTrailAsync(app, tvId);
        before.Should().HaveCount(3);

        // A entrega volta para a fila (como se o processo tivesse caído depois de aplicar e antes de marcar) e o despachante a refaz.
        await using (var devices = DevicesApp.CreateContext(app.App.Database.OwnerConnection))
        {
            await devices.Set<OutboxMessage>().Where(m => m.Type == TvDirectUsed.EventType)
                .ExecuteUpdateAsync(m => m.SetProperty(x => x.ProcessedAt, (DateTimeOffset?)null).SetProperty(x => x.NextAttemptAt, app.App.Time.GetUtcNow().AddMinutes(-1)), Ct);
        }

        app.App.Services.GetRequiredService<OutboxSignal>().Notify(new ModuleKey("devices"));
        await TransportApp.WaitUntilAsync(async () =>
            (await DirectUsesAsync(app)).All(m => m.ProcessedAt is not null), "a reentrega processada");

        (await TvTrailAsync(app, tvId)).Should().BeEquivalentTo(before, "a reentrega do mesmo evento não grava de novo");
        (await DirectUsesAsync(app)).Should().OnlyContain(m => m.Attempts == 0 && m.LastError == null);
    }
}
