using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>An app the TV gave no icon for shows the one the owner of the TV already had (<see cref="TvAppIcons"/>).</summary>
internal sealed class EfShortcutReader(
    TvDbContext db, IAgentPresenceReader presence, ITvCurrentSelection selection, TvAppIcons icons) : ITvShortcutReader
{
    public async Task<IReadOnlyList<TvShortcut>> ListAsync(Guid tvId, CancellationToken cancellationToken)
    {
        // The selection of the request mostly knows the owner, and then everything comes in one command.
        var owner = selection.TryGet(out var target) && target!.Id == tvId ? target.OwnerId : null;
        var rows = await db.Shortcuts.AsNoTracking()
            .Where(s => s.TvId == tvId)
            .OrderBy(s => s.Position)

            // Desempate fixo: uma lista nova do agente chegando junto de uma reordenação pode repetir uma posição por um instante.
            .ThenBy(s => s.Id)
            .Select(s => new
            {
                Shortcut = s,
                Tv = db.Tvs.Where(tv => tv.Id == s.TvId).Select(tv => new { tv.AgentSlug, tv.OwnerId }).FirstOrDefault(),
                Kept = db.AppIcons.FirstOrDefault(i => s.IconData == null && i.OwnerId == owner && i.Package == s.Package),
            })
            .ToListAsync(cancellationToken);
        var tv = rows.FirstOrDefault()?.Tv;
        IReadOnlyList<string> capabilities = tv?.AgentSlug is { } agent ? presence.Get(agent)?.Capabilities ?? [] : [];
        rows.RemoveAll(row => ShortcutFamily.IsForeignUninstalled(row.Shortcut, capabilities));
        var kept = rows.Where(row => row.Kept is not null).ToDictionary(row => row.Shortcut.Package, row => row.Kept!.ToIcon(), StringComparer.Ordinal);

        // A member by a link, or the list of the agent: the owner has to be found, only when some icon is missing.
        string[] lacking = owner is null ? [.. rows.Where(row => row.Shortcut.IconData is null).Select(row => row.Shortcut.Package)] : [];
        if (tv is not null && lacking.Length > 0 && await icons.OwnerOfAsync(tv.AgentSlug, tv.OwnerId, cancellationToken) is { } found)
        {
            kept = await icons.ForAsync(found, lacking, cancellationToken);
        }

        return [.. rows.Select(row => TvShortcut.From(row.Shortcut)).Select(
            s => s.IconDataUri is null && kept.TryGetValue(s.Package, out var icon) ? s with { IconDataUri = icon.ToDataUri() } : s)];
    }
}
