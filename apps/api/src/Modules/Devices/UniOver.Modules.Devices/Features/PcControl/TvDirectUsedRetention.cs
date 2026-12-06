using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>
/// Apaga da outbox de Devices (e da fila de mortos) os avisos de uso do canal direto da TV com mais de
/// <see cref="TvDirectUsed.RetentionDays"/> dias. O aviso da abertura leva IP e User-Agent, que na trilha da TV seguem o prazo dela: sem
/// esta limpeza, a cópia da outbox os guardaria para sempre. Da outbox sai só o que já foi entregue (o pendente segue com o despachante).
/// Entra no serviço de retenção que já existe (<c>AuditPurge</c>, um despertar por dia), sem laço próprio.
/// </summary>
internal static class TvDirectUsedRetention
{
    public const string JobName = "devices_tv_direct_used";

    public static readonly TimeSpan Retention = TimeSpan.FromDays(TvDirectUsed.RetentionDays);

    public static async Task<long> PurgeExpiredAsync(DevicesDbContext db, TimeProvider time, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(time);

        var floor = time.GetUtcNow() - Retention;
        var delivered = await db.Set<OutboxMessage>()
            .Where(m => m.Type == TvDirectUsed.EventType && m.ProcessedAt != null && m.CreatedAt < floor)
            .ExecuteDeleteAsync(cancellationToken);
        var dead = await db.Set<DeadLetter>()
            .Where(m => m.Type == TvDirectUsed.EventType && m.OccurredAt < floor)
            .ExecuteDeleteAsync(cancellationToken);
        return (long)delivered + dead;
    }

    public static IServiceCollection AddTvDirectUsedRetention(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.AddSingleton(new AuditPurgeJob(
            JobName,
            async (provider, cancellationToken) => await PurgeExpiredAsync(
                provider.GetRequiredService<DevicesDbContext>(), provider.GetRequiredService<TimeProvider>(), cancellationToken)));
        return services;
    }
}
