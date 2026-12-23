using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>A TV belongs to whoever paired its PC, removed PCs included. The Devices answers that; no copy is kept here.</summary>
internal sealed class TvOwnership(TvDbContext db, IAgentDirectory agents) : ITvOwnership
{
    public async Task<IReadOnlyCollection<Guid>> OwnedAmongAsync(
        Guid userId, IReadOnlyCollection<Guid> tvIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(tvIds);

        var asked = tvIds.Distinct().ToArray();
        if (asked.Length == 0)
        {
            return [];
        }

        var tvs = await db.Tvs.AsNoTracking()
            .Where(t => asked.Contains(t.Id))
            .Select(t => new { t.Id, t.AgentSlug })
            .ToListAsync(cancellationToken);
        var owned = new List<Guid>(tvs.Count);
        foreach (var tv in tvs)
        {
            if (await agents.WasPairedByAsync(userId, tv.AgentSlug, cancellationToken))
            {
                owned.Add(tv.Id);
            }
        }

        return owned;
    }
}
