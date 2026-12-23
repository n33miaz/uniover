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

        var slugs = await agents.ListSlugsPairedByAsync(userId, cancellationToken);
        if (slugs.Count == 0)
        {
            return [];
        }

        return await db.Tvs.AsNoTracking()
            .Where(t => asked.Contains(t.Id) && slugs.Contains(t.AgentSlug))
            .Select(t => t.Id)
            .ToListAsync(cancellationToken);
    }
}
