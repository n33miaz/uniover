using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Messaging;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// O aviso de uso do canal direto da TV leva IP e User-Agent: a cópia na outbox de Devices (e na fila de mortos) sai depois do prazo
/// da trilha da TV, com o papel da aplicação. O que ainda não foi entregue fica, e os outros eventos não são tocados.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvDirectUsedRetentionTests(PostgresFixture postgres)
{
    private static readonly DateTimeOffset Now = new(2026, 11, 20, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static OutboxMessage Outbox(string type, DateTimeOffset createdAt, bool delivered) => new()
    {
        Id = IdGenerator.NewId(),
        Type = type,
        Payload = "{}",
        OccurredAt = createdAt,
        CreatedAt = createdAt,
        NextAttemptAt = createdAt,
        ProcessedAt = delivered ? createdAt : null,
    };

    private static DeadLetter Dead(string type, DateTimeOffset occurredAt) => new()
    {
        Id = IdGenerator.NewId(),
        Type = type,
        Payload = "{}",
        OccurredAt = occurredAt,
        FailedAt = occurredAt,
        Attempts = 5,
    };

    [Fact]
    public async Task TheDeliveredUses_OlderThanTheTrailRetention_LeaveTheOutbox_AndNothingElseDoes()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using (var migrate = DevicesApp.CreateContext(database.OwnerConnection))
        {
            await migrate.Database.MigrateAsync(Ct);
        }

        var old = Now - TvDirectUsedRetention.Retention - TimeSpan.FromHours(1);
        var recent = Now - TvDirectUsedRetention.Retention + TimeSpan.FromHours(1);
        var expired = Outbox(TvDirectUsed.EventType, old, delivered: true);
        var expiredDead = Dead(TvDirectUsed.EventType, old);
        var kept = new object[]
        {
            Outbox(TvDirectUsed.EventType, recent, delivered: true),
            Outbox(TvDirectUsed.EventType, old, delivered: false),
            Outbox("devices.agent-revoked.v1", old, delivered: true),
            Dead(TvDirectUsed.EventType, recent),
            Dead("devices.agent-revoked.v1", old),
        };
        await using (var seed = DevicesApp.CreateContext(database.OwnerConnection))
        {
            seed.AddRange(kept);
            seed.Add(expired);
            seed.Add(expiredDead);
            await seed.SaveChangesAsync(Ct);
        }

        long removed;
        await using (var runtime = DevicesApp.CreateContext(database.RuntimeConnection))
        {
            removed = await TvDirectUsedRetention.PurgeExpiredAsync(runtime, new FakeTimeProvider(Now), Ct);
        }

        removed.Should().Be(2);
        await using var check = DevicesApp.CreateContext(database.OwnerConnection);
        (await check.Set<OutboxMessage>().Select(m => m.Id).ToListAsync(Ct)).Should().NotContain(expired.Id).And.HaveCount(3);
        (await check.Set<DeadLetter>().Select(m => m.Id).ToListAsync(Ct)).Should().NotContain(expiredDead.Id).And.HaveCount(2);
    }

    [Fact]
    public void TheRetention_IsTheOneOfTheTvCommandTrail()
    {
        TvDirectUsed.RetentionDays.Should().Be(UniOver.BuildingBlocks.Persistence.AuditRetentionPolicy.CommandDays);
        TvDirectUsedRetention.Retention.Should().Be(TimeSpan.FromDays(TvDirectUsed.RetentionDays));
    }
}
