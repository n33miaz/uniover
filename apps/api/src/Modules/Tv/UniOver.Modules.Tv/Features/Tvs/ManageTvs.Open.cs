using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>A PC that is now on another TV of its account: the id the PC gives to it, and the record that had the PC until now.</summary>
/// <param name="FormerKind">The kind of TV the PC had, as its agent told before the switch.</param>
internal sealed record PcHandover(string AgentSlug, string NearbyId, Guid? FormerId, string? FormerKind);

internal sealed partial class ManageTvsHandler
{
    /// <summary>
    /// Writes that the PC left one TV for another. False, with nothing written, when what was decided before the switch no longer holds.
    /// </summary>
    /// <param name="isCurrent">Asked under the lock: no other switch of this PC began meanwhile.</param>
    public async Task<bool> HandOverAsync(Guid tvId, PcHandover pc, Guid userId, Func<bool> isCurrent)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        foreach (var id in new[] { tvId, pc.FormerId ?? tvId }.Distinct().Order())
        {
            await TvRowLock.LockAsync(db, id, CancellationToken.None);
        }

        var former = await db.Tvs.SingleOrDefaultAsync(t => t.AgentSlug == pc.AgentSlug, CancellationToken.None);
        var taking = await db.Tvs.SingleOrDefaultAsync(t => t.Id == tvId, CancellationToken.None);
        if (!isCurrent() || former?.Id != pc.FormerId || taking is not { AgentSlug: null } || taking.OwnerId != userId
            || await db.IsJoinedAsync(tvId, CancellationToken.None)
            || !await linked.IsLinkedAsync(userId, pc.AgentSlug, CancellationToken.None))
        {
            return false;
        }

        var now = time.GetUtcNow();
        if (former is not null)
        {
            former.Park(pc.FormerKind, userId, now);
            // Nobody sends keys to the PC any more because of the TV it had.
            await PublishAccessRemovedAsync(pc.AgentSlug, null, CancellationToken.None);
            // On its own, before the other: one PC is never on two TVs.
            await db.SaveChangesAsync(CancellationToken.None);
        }

        taking.TakePc(pc.AgentSlug, pc.NearbyId, userId, now);
        try
        {
            await db.SaveChangesAsync(CancellationToken.None);
        }
        catch (DbUpdateException ex) when (IsAgentTaken(ex))
        {
            db.ChangeTracker.Clear();
            return false;
        }

        await transaction.CommitAsync(CancellationToken.None);

        if (former is not null)
        {
            await watcher.SynchronizeBindingAsync(db, former, resolver, watcher.Announce);
        }

        await watcher.SynchronizeBindingAsync(db, taking, resolver, watcher.Announce);
        await ReconcileCleanupAsync(pc.AgentSlug, CancellationToken.None);
        return true;
    }

    /// <summary>
    /// For each record of a phone that the account owns, the TV of a PC, among the ones it sees, that is the same: the PC proved it when
    /// it got the permission of the phone, or had that record before.
    /// </summary>
    private async Task<Dictionary<Guid, Guid>> SameTvsAsync(IReadOnlyList<ListedTv> visible, CancellationToken cancellationToken)
    {
        var onPcs = visible.Where(l => l.Tv is { AgentSlug: not null, NearbyId: not null })
            .ToDictionary(l => (l.Tv.AgentSlug, l.Tv.NearbyId!), l => l.Tv.Id);
        var ofPhones = visible.Where(l => l.IsOwner && l.Tv is { AgentSlug: null, DeviceHash: not null }).Select(l => l.Tv).ToList();
        if (onPcs.Count == 0 || ofPhones.Count == 0)
        {
            return [];
        }

        Guid[] ids = [.. ofPhones.Select(t => t.Id)];
        var links = await db.TvPhoneAccess.AsNoTracking().Where(a => ids.Contains(a.TvId) && a.ProvenAt != null && a.DropAt == null)
            .Select(a => new { a.TvId, Slug = a.AgentSlug, a.NearbyId }).ToListAsync(cancellationToken);
        links.AddRange(ofPhones.Where(t => t is { ParkedOn: not null, NearbyId: not null })
            .Select(t => new { TvId = t.Id, Slug = t.ParkedOn!, NearbyId = t.NearbyId! }));
        return links.Where(l => onPcs.ContainsKey((l.Slug, l.NearbyId))).DistinctBy(l => l.TvId)
            .ToDictionary(l => l.TvId, l => onPcs[(l.Slug, l.NearbyId)]);
    }
}
