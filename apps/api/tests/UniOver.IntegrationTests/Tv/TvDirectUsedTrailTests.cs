using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// O assinante da TV para o uso do canal direto (<c>devices.tv-direct-used.v1</c>): grava a trilha direto no banco, com o papel da
/// aplicação, e o inbox do schema <c>tv</c> faz a reentrega (ou duas entregas ao mesmo tempo) do mesmo evento valer uma vez só.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvDirectUsedTrailTests(PostgresFixture postgres)
{
    private static readonly DateTimeOffset Day = new(2026, 10, 14, 0, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Noon = Day.AddHours(12);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private async Task<TestDatabase> StartAsync()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using var migrate = TvApp.CreateContext(database.OwnerConnection);
        await migrate.Database.MigrateAsync(Ct);
        return database;
    }

    private static TvDirectUsed Closed(Guid user, Guid tv, int keys, int texts, DateTimeOffset at) =>
        new(IdGenerator.NewId(), at, user, tv, "pc-sala", keys, texts, "idle", null, null);

    /// <summary>Uma entrega como a do despachante: contexto novo (do papel da aplicação) a cada vez.</summary>
    private static async Task DeliverAsync(TestDatabase database, TvDirectUsed integrationEvent)
    {
        await using var db = TvApp.CreateContext(database.RuntimeConnection);
        await new TvDirectUsedHandler(db, TimeProvider.System).HandleAsync(integrationEvent, Ct);
    }

    private static async Task<List<CommandAuditEntry>> RowsAsync(TestDatabase database, Guid tv)
    {
        await using var db = TvApp.CreateContext(database.OwnerConnection);
        return await db.CommandAudit.AsNoTracking().Where(a => a.TvId == tv).OrderBy(a => a.Command).ToListAsync(Ct);
    }

    private static async Task<int> InboxAsync(TestDatabase database, Guid eventId)
    {
        await using var db = TvApp.CreateContext(database.OwnerConnection);
        return await db.Set<InboxMessage>().CountAsync(m => m.EventId == eventId && m.Consumer == TvDirectUsedHandler.Consumer, Ct);
    }

    [Fact]
    public async Task TheSameEventDeliveredAgain_DoesNotDuplicateTheTrail()
    {
        var database = await StartAsync();
        var tv = Guid.NewGuid();
        var used = Closed(Guid.NewGuid(), tv, keys: 42, texts: 2, Noon);

        await DeliverAsync(database, used);
        await DeliverAsync(database, used);
        await DeliverAsync(database, used);

        var rows = await RowsAsync(database, tv);
        rows.Select(a => (a.Command, a.Detail)).Should().BeEquivalentTo(
        [
            (TvCommandNames.Key, "via=direct count=42 reason=idle"),
            (TvCommandNames.Text, "via=direct count=2 reason=idle"),
        ]);
        (await InboxAsync(database, used.Id)).Should().Be(1);
    }

    [Fact]
    public async Task TheSameEventDeliveredAtOnce_ByManyDeliveries_WritesTheTrailOnce()
    {
        var database = await StartAsync();
        var tv = Guid.NewGuid();
        var used = Closed(Guid.NewGuid(), tv, keys: 9, texts: 1, Noon);

        await Race.RunTogetherAsync(6, async _ =>
        {
            await DeliverAsync(database, used);
            return true;
        }, Ct);

        (await RowsAsync(database, tv)).Should().HaveCount(2, "uma linha das teclas e uma dos textos, mesmo com seis entregas juntas");
        (await InboxAsync(database, used.Id)).Should().Be(1);
    }

    [Fact]
    public async Task DifferentEvents_WithTheSameSums_AreDifferentRows()
    {
        var database = await StartAsync();
        var tv = Guid.NewGuid();
        var user = Guid.NewGuid();

        await DeliverAsync(database, Closed(user, tv, keys: 3, texts: 0, Noon));
        await DeliverAsync(database, Closed(user, tv, keys: 3, texts: 0, Noon));

        (await RowsAsync(database, tv)).Should().HaveCount(2, "a chave é o id do evento, não o conteúdo: dois canais iguais são duas linhas");
    }

    [Fact]
    public async Task TheOpening_IsOneRow_AtTheInstantOfTheEvent_WithTheClient()
    {
        var database = await StartAsync();
        var tv = Guid.NewGuid();
        var user = Guid.NewGuid();
        var opened = new TvDirectUsed(
            IdGenerator.NewId(), Noon, user, tv, "pc-sala", 0, 0, TvDirectUsed.OpenedReason, "203.0.113.7", "Navegador de teste");

        await DeliverAsync(database, opened);

        var row = (await RowsAsync(database, tv)).Should().ContainSingle().Subject;
        row.Command.Should().Be(TvCommandNames.Key);
        row.Detail.Should().Be("via=direct opened");
        row.UserId.Should().Be(user);
        row.AgentId.Should().Be("pc-sala");
        row.OccurredAt.Should().Be(Noon, "a linha leva o instante do uso, não o da entrega (que pode vir bem depois)");
        row.Ip.Should().Be("203.0.113.7");
        row.UserAgent.Should().Be("Navegador de teste");
    }

    [Fact]
    public async Task AClosingWithNothingCarried_WritesNoRow_ButIsStillMarkedAsApplied()
    {
        var database = await StartAsync();
        var tv = Guid.NewGuid();
        var used = Closed(Guid.NewGuid(), tv, keys: 0, texts: 0, Noon);

        await DeliverAsync(database, used);

        (await RowsAsync(database, tv)).Should().BeEmpty();
        (await InboxAsync(database, used.Id)).Should().Be(1);
    }

    [Fact]
    public async Task AtTheDailyLimit_TheEventWritesOnlyTheSummary_AndARedeliveryAddsNothing()
    {
        var database = await StartAsync();
        var user = Guid.NewGuid();
        var tv = Guid.NewGuid();
        await using (var seed = TvApp.CreateContext(database.OwnerConnection))
        {
            var limit = EfCommandAudit.DailyLimitPerUser;
            await seed.Database.ExecuteSqlAsync(
                $"INSERT INTO tv.command_audit (id, user_id, tv_id, command, detail, ok, occurred_at) SELECT gen_random_uuid(), {user}, {Guid.Empty}, 'tv.key', 'HOME', true, {Day} + g * interval '1 millisecond' FROM generate_series(1, {limit}) g",
                Ct);
        }

        var used = Closed(user, tv, keys: 5, texts: 1, Noon);
        await DeliverAsync(database, used);
        await DeliverAsync(database, used);

        await using var db = TvApp.CreateContext(database.OwnerConnection);
        (await db.CommandAudit.CountAsync(a => a.UserId == user && a.Detail != null && a.Detail.StartsWith("via=direct"), Ct))
            .Should().Be(0, "o teto diário vale também para o canal direto");
        (await db.CommandAudit.CountAsync(a => a.UserId == user && a.Command == TvCommandNames.AuditLimit, Ct)).Should().Be(1);
    }
}
