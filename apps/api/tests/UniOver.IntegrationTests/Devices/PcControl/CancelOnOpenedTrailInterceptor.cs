using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// Derruba a requisição no instante exato em que a trilha de abertura do canal é gravada: antes de o banco receber o comando
/// (<paramref name="afterSave"/> falso) ou logo depois de o commit terminar (<paramref name="afterSave"/> verdadeiro). Dispara uma vez só.
/// </summary>
internal sealed class CancelOnOpenedTrailInterceptor(CancellationTokenSource cancelled, bool afterSave) : SaveChangesInterceptor
{
    private bool _armed;

    private bool _fired;

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        if (!_fired && eventData.Context!.ChangeTracker.Entries<PairingAuditEntry>()
                .Any(e => e.State == EntityState.Added && e.Entity.Event == PairingEvents.PcDirectOpened))
        {
            _fired = true;
            if (afterSave)
            {
                _armed = true;
            }
            else
            {
                cancelled.Cancel();
            }
        }

        return ValueTask.FromResult(result);
    }

    public override ValueTask<int> SavedChangesAsync(
        SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        if (_armed)
        {
            _armed = false;
            cancelled.Cancel();
        }

        return ValueTask.FromResult(result);
    }
}
