using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// A TV belongs to whoever paired its PC, removed PCs included. The Devices answers that; no copy is kept here. A TV without a PC
/// belongs to the account written on it.
/// </summary>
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
        return await db.Tvs.AsNoTracking()
            .Where(t => asked.Contains(t.Id) && (slugs.Contains(t.AgentSlug!) || (t.AgentSlug == null && t.OwnerId == userId)))
            .Select(t => t.Id)
            .ToListAsync(cancellationToken);
    }
}
