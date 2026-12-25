using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Um PC de outra conta, conectado agora na mesma rede de quem pergunta: só o nome, nada que o comande.</summary>
internal sealed record PcNearbySummary(string Name);

/// <summary>
/// Quem não tem PC próprio com o controle ligado e abre o app na mesma rede de um PC conectado de outra conta (a segunda pessoa da
/// casa, no Wi-Fi de casa) ouvia só "nenhum PC" e via o cartão "em breve": um nada mudo. Aqui a API reconhece o PC pela rede (o mesmo
/// endereço público no IPv4, o mesmo prefixo /64 no IPv6, como na instalação pela página <c>/conectar</c>) e devolve o nome dele, para a
/// tela dizer o que fazer. Não libera nada: o controle continua só de quem pareou ou recebeu o PC (ver <see cref="PcAgentResolver"/>).
/// </summary>
internal sealed class PcNearbyFinder(
    DevicesDbContext db,
    IAgentPresenceReader presence,
    IOptions<DevicesModuleOptions> options,
    AgentConnections? connections = null)
{
    /// <summary>Teto da lista: numa casa cabem poucos PCs, e a resposta nunca vira um inventário da rede.</summary>
    public const int MaxNearby = 3;

    public async Task<IReadOnlyList<PcNearbySummary>> FindAsync(Guid userId, string? callerIp, CancellationToken cancellationToken)
    {
        if (!options.Value.PcNearbyHint || connections is null || string.IsNullOrEmpty(callerIp))
        {
            return [];
        }

        var others = await db.Agents.AsNoTracking()
            .Where(a => a.RevokedAt == null && a.PairedBy != userId && !db.PcMembers.Any(m => m.AgentId == a.Id && m.UserId == userId))
            .OrderBy(a => a.CreatedAt)
            .Select(a => new { a.Slug, a.Name })
            .ToListAsync(cancellationToken);
        return [.. others
            .Where(a => presence.Get(a.Slug) is { Connected: true } info
                && info.Capabilities.Contains(PcMessages.Capability, StringComparer.Ordinal)
                && ConnectSession.SameNetwork(connections.RemoteIpOf(a.Slug), callerIp))
            .Take(MaxNearby)
            .Select(a => new PcNearbySummary(a.Name))];
    }
}
