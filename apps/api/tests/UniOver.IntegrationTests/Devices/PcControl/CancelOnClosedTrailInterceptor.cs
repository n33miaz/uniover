using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Derruba a requisição antes de o banco receber a primeira gravação que leva a trilha de fechamento de um canal
/// (a troca do canal anterior). Dispara uma vez só: a limpeza que vem depois grava normalmente.
/// </summary>
internal sealed class CancelOnClosedTrailInterceptor(CancellationTokenSource cancelled) : SaveChangesInterceptor
{
    private bool _fired;

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (!_fired && eventData.Context!.ChangeTracker.Entries<PairingAuditEntry>()
                .Any(e => e.State == EntityState.Added && e.Entity.Event == PairingEvents.PcDirectClosed))
        {
            _fired = true;
            cancelled.Cancel();
        }

        return ValueTask.FromResult(result);
    }
}
