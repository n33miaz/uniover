using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Messaging;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Features.Retention;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// A limpeza do inbox do schema <c>tv</c>, com o papel da aplicação: sai o que foi aplicado antes do prazo, fica o que ainda está
/// dentro dele.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvInboxRetentionTests(PostgresFixture postgres)
{
    private static readonly DateTimeOffset Now = new(2026, 11, 20, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static InboxMessage Applied(DateTimeOffset at, string consumer = "tv.direct-use-trail") =>
        new() { EventId = IdGenerator.NewId(), Consumer = consumer, ProcessedAt = at };

    [Theory]
    [InlineData(null)]
    [InlineData(90)]
    public async Task RowsOlderThanTheRetention_AreRemoved_AndRecentOnesAreKept(int? configuredDays)
    {
        var options = new TvModuleOptions();
        if (configuredDays is { } days)
        {
            options.InboxRetentionDays = days;
        }

        var database = await postgres.CreateDatabaseAsync();
        await using (var migrate = TvApp.CreateContext(database.OwnerConnection))
        {
            await migrate.Database.MigrateAsync(Ct);
        }

        var floor = Now - options.InboxRetention;
        var expired = new[] { Applied(floor - TimeSpan.FromHours(1)), Applied(floor - TimeSpan.FromDays(200), "tv.other-consumer") };
        var kept = new[] { Applied(floor), Applied(floor + TimeSpan.FromHours(1)), Applied(Now) };
        await using (var seed = TvApp.CreateContext(database.OwnerConnection))
        {
            seed.AddRange(expired);
            seed.AddRange(kept);
            await seed.SaveChangesAsync(Ct);
        }

        long removed;
        await using (var runtime = TvApp.CreateContext(database.RuntimeConnection))
        {
            removed = await TvInboxRetention.PurgeExpiredAsync(runtime, new FakeTimeProvider(Now), options.InboxRetention, Ct);
        }

        removed.Should().Be(expired.Length);
        await using var check = TvApp.CreateContext(database.OwnerConnection);
        (await check.Set<InboxMessage>().Select(m => m.EventId).ToListAsync(Ct))
            .Should().BeEquivalentTo(kept.Select(m => m.EventId));
    }
}
