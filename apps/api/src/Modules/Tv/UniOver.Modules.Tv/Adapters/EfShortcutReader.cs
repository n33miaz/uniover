using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Adapters;

internal sealed class EfShortcutReader(TvDbContext db, IAgentPresenceReader presence) : ITvShortcutReader
{
    public async Task<IReadOnlyList<TvShortcut>> ListAsync(Guid tvId, CancellationToken cancellationToken)
    {
        var shortcuts = await db.Shortcuts.AsNoTracking()
            .Where(s => s.TvId == tvId)
            .OrderBy(s => s.Position)

            // Desempate fixo: uma lista nova do agente chegando junto de uma reordenação pode repetir uma posição por um instante.
            .ThenBy(s => s.Id)
            .Select(s => new { Shortcut = s, Agent = db.Tvs.Where(tv => tv.Id == s.TvId).Select(tv => tv.AgentSlug).FirstOrDefault() })
            .ToListAsync(cancellationToken);
        IReadOnlyList<string> capabilities = shortcuts.FirstOrDefault()?.Agent is { } agent ? presence.Get(agent)?.Capabilities ?? [] : [];
        return [.. shortcuts.Select(row => row.Shortcut).Where(shortcut => !ShortcutFamily.IsForeignUninstalled(shortcut, capabilities)).Select(TvShortcut.From)];
    }
}
