using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Retention;

/// <summary>
/// Apaga do inbox do schema <c>tv</c> os registros de eventos aplicados há mais de
/// <see cref="TvModuleOptions.InboxRetentionDays"/> dias. O prazo conta do instante em que o evento foi aplicado aqui, e tem de ser
/// maior que qualquer janela de reentrega da outbox: sem o registro, uma reentrega aplicaria o efeito de novo.
/// Entra no serviço de retenção que já existe (<c>AuditPurge</c>, um despertar por dia), sem laço próprio.
/// </summary>
internal static class TvInboxRetention
{
    public const string JobName = "tv_inbox";

    public static async Task<long> PurgeExpiredAsync(
        TvDbContext db, TimeProvider time, TimeSpan retention, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(time);

        var floor = time.GetUtcNow() - retention;
        return await db.Set<InboxMessage>()
            .Where(m => m.ProcessedAt < floor)
            .ExecuteDeleteAsync(cancellationToken);
    }

    public static IServiceCollection AddTvInboxRetention(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.AddSingleton(new AuditPurgeJob(
            JobName,
            async (provider, cancellationToken) => await PurgeExpiredAsync(
                provider.GetRequiredService<TvDbContext>(),
                provider.GetRequiredService<TimeProvider>(),
                provider.GetRequiredService<IOptions<TvModuleOptions>>().Value.InboxRetention,
                cancellationToken)));
        return services;
    }
}
