using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Adapters;

internal sealed class EfShortcutReader(TvDbContext db, IAgentPresenceReader presence, TvAppIcons icons) : ITvShortcutReader
{
    public async Task<IReadOnlyList<TvShortcut>> ListAsync(Guid tvId, CancellationToken cancellationToken)
    {
        var shortcuts = await db.Shortcuts.AsNoTracking()
            .Where(s => s.TvId == tvId)
            .OrderBy(s => s.Position)

            // Desempate fixo: uma lista nova do agente chegando junto de uma reordenação pode repetir uma posição por um instante.
            .ThenBy(s => s.Id)
            .ToListAsync(cancellationToken);
        var tv = shortcuts.Count == 0 ? null : await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == tvId, cancellationToken);
        IReadOnlyList<string> capabilities = tv?.AgentSlug is { } agent ? presence.Get(agent)?.Capabilities ?? [] : [];
        TvShortcut[] listed = [.. shortcuts.Where(shortcut => !ShortcutFamily.IsForeignUninstalled(shortcut, capabilities)).Select(TvShortcut.From)];
        return tv is null ? listed : await WithKeptIconsAsync(tv, listed, cancellationToken);
    }

    /// <summary>An app the TV gave no icon for shows the one its owner already had.</summary>
    private async Task<IReadOnlyList<TvShortcut>> WithKeptIconsAsync(ConfiguredTv tv, TvShortcut[] listed, CancellationToken cancellationToken)
    {
        string[] lacking = [.. listed.Where(s => s.IconDataUri is null).Select(s => s.Package)];
        if (lacking.Length == 0 || await icons.OwnerOfAsync(tv, cancellationToken) is not { } owner)
        {
            return listed;
        }

        var kept = await icons.ForAsync(owner, lacking, cancellationToken);
        return [.. listed.Select(s => s.IconDataUri is null && kept.TryGetValue(s.Package, out var icon) ? s with { IconDataUri = icon.ToDataUri() } : s)];
    }
}
