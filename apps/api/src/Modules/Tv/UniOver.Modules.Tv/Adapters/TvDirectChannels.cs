using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Features.Selection;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// A porta do módulo TV para o canal direto (<see cref="ITvDirectChannels"/>). Quem pode levar teclas e texto de uma TV pelo canal é
/// quem poderia mandá-los pela nuvem: a mesma permissão (<c>tv:control</c>, lida do banco com cache curto, nunca do JWT) e a mesma
/// regra de visibilidade de TV por conta (<see cref="TvSelectionService"/>). Falha fechada: sem poder consultar, nada é concedido.
/// </summary>
internal sealed class TvDirectChannels(IAccessGrants grants, TvSelectionService selection, ImplicitAccessGate gate) : ITvDirectChannels
{
    public async Task<TvDirectTarget?> ResolveAsync(Guid userId, Guid? tvId, CancellationToken cancellationToken = default)
    {
        if (!gate.IsOpen
            || !await grants.HasAsync(userId, AccessPermissions.TvModule, cancellationToken)
            || !await grants.HasAsync(userId, AccessPermissions.TvControl, cancellationToken))
        {
            return null;
        }

        var target = await selection.ResolveAsync(userId, tvId, cancellationToken);

        // A TV padrão ainda sem linha salva (o contrato antigo) não tem id para a trilha nem filiação a conferir: segue pela nuvem.
        return target is { IsPersisted: true } && !string.IsNullOrWhiteSpace(target.AgentSlug)
            ? new TvDirectTarget(target.Id, target.AgentSlug)
            : null;
    }
}
