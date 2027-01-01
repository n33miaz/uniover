using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// O agente novo do mesmo PC herda a TV do antigo (ADR 0030). Usa a mesma troca de computador da tela de TVs, que confere o
/// agente novo, fecha o canal direto do antigo, alinha a ligação em memória e as preferências de limpeza. A entrega é "pelo menos
/// uma vez" e a troca é idempotente: numa reentrega nenhuma TV aponta mais para o antigo e nada muda.
/// </summary>
internal sealed partial class AgentReplacedHandler(
    TvDbContext db, ManageTvsHandler tvs, PhoneAccessWorker phoneAccess, TimeProvider time, ILogger<AgentReplacedHandler> logger)
    : IIntegrationEventHandler<AgentReplaced>
{
    public async Task HandleAsync(AgentReplaced integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        await PhoneAccessRows.ReplaceAgentAsync(db, integrationEvent.OldSlug, integrationEvent.NewSlug, time.GetUtcNow(), cancellationToken);
        phoneAccess.Notify();
        // The TVs this PC left for another one still wait for it.
        await db.Tvs.Where(t => t.ParkedOn == integrationEvent.OldSlug)
            .ExecuteUpdateAsync(set => set.SetProperty(t => t.ParkedOn, integrationEvent.NewSlug), cancellationToken);
        var ids = await db.Tvs.AsNoTracking()
            .Where(t => t.AgentSlug == integrationEvent.OldSlug)
            .Select(t => t.Id)
            .ToListAsync(cancellationToken);
        var origin = new TvCommandOrigin(integrationEvent.ReplacedBy, new ClientInfo(null, null));
        foreach (var id in ids)
        {
            var (_, error) = await tvs.UpdateAsync(id, new UpdateTvRequest(integrationEvent.NewSlug, null), origin, moveConfirmed: true, cancellationToken);
            if (error is not null)
            {
                // Recusa definitiva (o agente novo já foi revogado ou já tem outra TV): repetir a entrega não mudaria nada.
                LogNotMoved(logger, id, error);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "A TV {TvId} não passou ao agente novo do mesmo PC: {Error}.")]
    private static partial void LogNotMoved(ILogger logger, Guid tvId, string error);
}
