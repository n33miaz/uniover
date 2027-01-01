using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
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
            .Where(t => asked.Contains(t.Id)).Where(OwnedBy(userId, slugs))
            .Select(t => t.Id)
            .ToListAsync(cancellationToken);
    }

    /// <param name="userId">The account.</param>
    /// <param name="slugs">Every PC it paired, removed ones included.</param>
    public static Expression<Func<ConfiguredTv, bool>> OwnedBy(Guid userId, IReadOnlyList<string> slugs) =>
        t => slugs.Contains(t.AgentSlug!) || (t.AgentSlug == null && t.OwnerId == userId);
}

/// <summary>
/// The TVs an account can give to its family: the ones it owns, read when asked, so one connected later is already there. A joined
/// record stays, by the name it had: what was given with its id still gives the TV, and the holder has to see it to take it back.
/// </summary>
internal sealed class TvShareableThings(TvDbContext db, IAgentDirectory agents) : IShareableThings
{
    public string ModulePermission => AccessPermissions.TvModule;

    public async Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default)
    {
        var slugs = await agents.ListSlugsPairedByAsync(holderId, cancellationToken);
        var owned = db.Tvs.AsNoTracking().Where(TvOwnership.OwnedBy(holderId, slugs));
        var things = await owned.Where(t => !db.TvJoins.Any(j => j.FromId == t.Id)).OrderBy(t => t.Name).ThenBy(t => t.Id)
            .Select(t => new ShareableThing(t.Id, t.Name))
            .ToListAsync(cancellationToken);
        var joined = await db.TvJoins.AsNoTracking().Where(j => owned.Any(t => t.Id == j.IntoId))
            .OrderBy(j => j.Name).ThenBy(j => j.FromId)
            .Select(j => new ShareableThing(j.FromId, j.Name))
            .ToListAsync(cancellationToken);
        return [.. things, .. joined];
    }
}
