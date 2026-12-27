using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Identity.Features.Households;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.PasswordRecovery;

/// <summary>
/// Limpeza dos registros de recuperação que já não servem para nada: os links de redefinição de senha (valem 20 minutos,
/// uma linha por pedido aceito) e os cadastros de autenticador começados e nunca confirmados (valem 10 minutos e guardam o
/// segredo cifrado).
/// <para>
/// Um link sai <see cref="ExpiredRetention"/> depois do vencimento, usado ou não. O limite de 3 pedidos por hora conta as
/// linhas por <c>created_at</c>; como o vencimento vem sempre depois da criação, nada da última hora é apagado, seja qual
/// for o estado da linha.
/// </para>
/// <para>
/// Um autenticador ATIVADO (<c>activated_at</c> preenchido) nunca sai, por mais antigo que seja o <c>expires_at</c> dele:
/// o vencimento só vale para o cadastro pendente, e apagá-lo tiraria o segundo fator da pessoa.
/// </para>
/// <para>Roda no despertar diário do serviço de retenção (nenhum relógio novo).</para>
/// </summary>
internal static class RecoveryRecordCleanup
{
    public const string JobName = "identity.recovery_records";

    /// <summary>Quanto tempo um link ou cadastro pendente vencido continua guardado.</summary>
    public static readonly TimeSpan ExpiredRetention = TimeSpan.FromDays(1);

    /// <summary>Apaga os links e os cadastros pendentes vencidos há mais do prazo; devolve quantas linhas saíram.</summary>
    public static async Task<long> RunAsync(IdentityDbContext db, TimeProvider time, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(time);

        var cutoff = time.GetUtcNow() - ExpiredRetention;

        // Condição só sobre expires_at: as duas tabelas têm índice nessa coluna.
        var links = await db.PasswordResetTokens
            .Where(t => t.ExpiresAt < cutoff)
            .ExecuteDeleteAsync(cancellationToken);

        var pending = await db.TotpFactors
            .Where(f => f.ActivatedAt == null && f.ExpiresAt < cutoff)
            .ExecuteDeleteAsync(cancellationToken);

        return links + pending;
    }
}

internal static class RecoveryRecordCleanupRegistration
{
    /// <summary>Entra na lista de trabalhos do serviço de retenção que já existe (o mesmo despertar diário).</summary>
    public static IServiceCollection AddRecoveryRecordCleanup(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.AddSingleton(new AuditPurgeJob(
            RecoveryRecordCleanup.JobName,
            async (provider, cancellationToken) =>
                await RecoveryRecordCleanup.RunAsync(
                    provider.GetRequiredService<IdentityDbContext>(),
                    provider.GetRequiredService<TimeProvider>(),
                    cancellationToken)

                // The people of a family whose end passed long ago leave in the same daily job.
                + await provider.GetRequiredService<HouseholdService>().RemoveEndedAsync(cancellationToken)));
        return services;
    }
}
