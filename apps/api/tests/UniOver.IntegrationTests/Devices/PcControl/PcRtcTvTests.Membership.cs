using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Tv;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Features.Tvs;

namespace UniOver.IntegrationTests.Devices.PcControl;

public sealed partial class PcRtcTvTests
{
    [Fact]
    public async Task TakingTheGuestOffTheTv_PublishesADurableEventInTheSameTransaction_ThatNamesTheComputerAndThePerson()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using var agent = await ConnectWithTvAsync(app);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        var tvId = await SeedTvAsync(app, guest.UserId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var manage = scope.ServiceProvider.GetRequiredService<ManageTvsHandler>();
            (await manage.ReplaceMembersAsync(tvId, [], Ct)).Should().NotBeNull();
        }

        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        var rows = await tvs.Set<OutboxMessage>().AsNoTracking().Where(m => m.Type == TvDirectAccessRemoved.EventType).ToListAsync(Ct);
        rows.Should().ContainSingle("a filiação saiu e o aviso foi gravado junto, na outbox do módulo TV");
        rows[0].Payload.Should().Contain(app.Agent.Slug).And.Contain(guest.UserId.ToString());
        await using var members = TvApp.CreateContext(app.App.Database.OwnerConnection);
        (await members.TvMembers.AnyAsync(m => m.TvId == tvId && m.UserId == guest.UserId, Ct)).Should().BeFalse();
    }

    // ---- a primeira filiação não tira nenhuma outra TV: nenhum canal fecha ----

    private static async Task<Guid> SeedDefaultTvAsync(TransportApp app)
    {
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);

        // A TV que a aprovação do pareamento criou é a padrão; só pode haver uma, e a do cenário é de outro computador.
        await tvs.Tvs.Where(paired => paired.IsDefault).ExecuteDeleteAsync(Ct);
        var tv = ConfiguredTv.Create("TV padrão", "pc-padrao", isDefault: true, OwnerIdOf(app), app.App.Time.GetUtcNow());
        tvs.Tvs.Add(tv);
        await tvs.SaveChangesAsync(Ct);
        return tv.Id;
    }

    private static async Task<List<OutboxMessage>> RemovalsAsync(TransportApp app)
    {
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        return await tvs.Set<OutboxMessage>().AsNoTracking().Where(m => m.Type == TvDirectAccessRemoved.EventType).ToListAsync(Ct);
    }

    [Fact]
    public async Task AFirstMembership_TakesNoOtherTvAway_AndPublishesNothing()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        var veteran = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Veterana", GuestWithTheTv);
        var defaultTvId = await SeedDefaultTvAsync(app);
        var otherTvId = await SeedTvAsync(app, veteran.UserId);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var manage = scope.ServiceProvider.GetRequiredService<ManageTvsHandler>();
            // Neither who already has a membership nor who gets the first one loses a TV.
            (await manage.ReplaceMembersAsync(otherTvId, [veteran.UserId, guest.UserId], Ct)).Should().NotBeNull();
        }

        (await RemovalsAsync(app)).Should().BeEmpty("a first membership takes no other TV away");

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var manage = scope.ServiceProvider.GetRequiredService<ManageTvsHandler>();
            (await manage.ReplaceMembersAsync(defaultTvId, [veteran.UserId], Ct)).Should().NotBeNull();
        }

        (await RemovalsAsync(app)).Should().BeEmpty("joining the default TV takes nothing away either");
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        (await tvs.TvMembers.AsNoTracking().Select(m => new { m.TvId, m.UserId }).ToListAsync(Ct)).Should().Contain(
        [
            new { TvId = otherTvId, veteran.UserId }, new { TvId = otherTvId, guest.UserId }, new { TvId = defaultTvId, veteran.UserId },
        ]);
    }

    [Fact]
    public async Task PairingATvWithAMemberWithNoMembership_TakesNoOtherTvAway_AndPublishesNothing()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Raphael", GuestWithTheTv);
        await SeedDefaultTvAsync(app);

        await using (var connection = new Npgsql.NpgsqlConnection(app.App.Database.OwnerConnection))
        {
            await connection.OpenAsync(Ct);
            await using var transaction = await connection.BeginTransactionAsync(Ct);
            await using var scope = app.App.Services.CreateAsyncScope();
            var registrar = scope.ServiceProvider.GetRequiredService<IPairedTvRegistrar>();
            var afterCommit = await registrar.RegisterAsync(
                new PairedTvRegistration("pc-quarto", "Quarto", "TV do quarto", OwnerIdOf(app), [guest.UserId], CanBeDefault: false),
                connection, transaction, Ct);
            await transaction.CommitAsync(Ct);
            afterCommit.Should().BeNull("nothing was recorded, so there is no delivery to wake up");
        }

        (await RemovalsAsync(app)).Should().BeEmpty("a first membership takes no other TV away");
        await using var tvs = TvApp.CreateContext(app.App.Database.OwnerConnection);
        (await tvs.TvMembers.AnyAsync(m => m.UserId == guest.UserId, Ct)).Should().BeTrue();
    }

    [Fact]
    public async Task AddingTheOwnerToANonDefaultTv_DoesNotCloseTheirChannelOnTheDefaultTv()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await SeedDefaultTvAsync(app);
        var otherTvId = await SeedTvAsync(app);

        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var manage = scope.ServiceProvider.GetRequiredService<ManageTvsHandler>();
            (await manage.ReplaceMembersAsync(otherTvId, [OwnerIdOf(app)], Ct)).Should().NotBeNull();
        }

        (await RemovalsAsync(app)).Should().BeEmpty("a membership in one TV takes no other TV away");
    }
}
