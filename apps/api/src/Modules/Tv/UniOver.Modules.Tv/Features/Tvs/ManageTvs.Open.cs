using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>A PC that is about to go to another TV of its account: the id the PC gives to it, and the record that has the PC now.</summary>
/// <param name="FormerKind">The kind of TV the PC has, as its agent tells before the switch.</param>
internal sealed record PcHandover(string AgentSlug, string NearbyId, FormerTv? Former, string? FormerKind)
{
    /// <summary>The TV that loses the PC. Null: the PC has none, or it is told to go to the one it has.</summary>
    public FormerTv? Leaves => Former?.NearbyId == NearbyId ? null : Former;
}

/// <summary>The TV that the PC leaves, and the id that brings the PC back to it, when it is known.</summary>
internal sealed record FormerTv(Guid Id, string? NearbyId);

internal sealed partial class ManageTvsHandler
{
    /// <summary>
    /// Before the PC is told to go to another TV: the one it has is parked, so that a lost answer, or a process that stops, never leaves
    /// that TV naming a PC that may be on another one. False, with nothing written, when what was decided no longer holds: then the PC
    /// must not be told.
    /// </summary>
    /// <param name="tvId">The record that takes the PC; null when the TV, chosen in a search, has none yet.</param>
    /// <param name="pc">The PC, where it goes and the TV it has.</param>
    /// <param name="userId">Who asked.</param>
    /// <param name="isCurrent">Asked under the lock: no other switch of this PC began meanwhile.</param>
    public async Task<bool> LeaveAsync(Guid? tvId, PcHandover pc, Guid userId, Func<bool> isCurrent)
    {
        ConfiguredTv? former;
        await using (var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None))
        {
            (var mayTake, former, _) = await LockForSwitchAsync(tvId, pc.AgentSlug, pc.Former, userId, isCurrent);
            if (!mayTake)
            {
                return false;
            }

            if (pc.Leaves is null)
            {
                former = null;
            }

            if (former is not null)
            {
                former.Park(pc.FormerKind, userId, time.GetUtcNow());
                // Nobody sends keys to the PC any more because of the TV it had.
                await PublishAccessRemovedAsync(pc.AgentSlug, null, CancellationToken.None);
                await db.SaveChangesAsync(CancellationToken.None);
            }

            await transaction.CommitAsync(CancellationToken.None);
        }

        if (former is not null)
        {
            await watcher.SynchronizeBindingAsync(db, former, resolver, watcher.Announce);
        }

        return true;
    }

    /// <summary>
    /// Writes that the PC, which no TV has since <see cref="LeaveAsync"/>, is on this one: the one it went to, or the former one when it
    /// surely stayed. False, with nothing written, when that no longer holds. A TV registered on the PC meanwhile keeps it.
    /// </summary>
    /// <param name="isCurrent">As in <see cref="LeaveAsync"/>.</param>
    public async Task<bool> TakePcAsync(Guid tvId, string agentSlug, string? nearbyId, Guid userId, Func<bool> isCurrent)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        var (mayTake, _, taking) = await LockForSwitchAsync(tvId, agentSlug, null, userId, isCurrent);
        if (!mayTake)
        {
            return false;
        }

        taking!.TakePc(agentSlug, nearbyId, userId, time.GetUtcNow());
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
        await watcher.SynchronizeBindingAsync(db, taking, resolver, watcher.Announce);
        return true;
    }

    /// <summary>
    /// The TV goes from a PC that does not reach it to one without a TV, which confirmed that it is on this one. It is parked and taken at
    /// once, so it is never seen without a PC. False, with nothing written, when what was decided no longer holds.
    /// </summary>
    /// <param name="tvId">The TV.</param>
    /// <param name="formerSlug">The PC that the TV still has to have.</param>
    /// <param name="pc">The PC that takes it, and the id that the TV still has to have.</param>
    /// <param name="ownerId">Who paired both PCs.</param>
    /// <param name="isCurrent">Asked under the lock: no other switch of the PC began, and the former one still does not reach the TV.</param>
    public async Task<bool> MoveToPcAsync(Guid tvId, string formerSlug, PcHandover pc, Guid ownerId, Func<bool> isCurrent)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        // What was read before the lock would hide what another request wrote.
        db.ChangeTracker.Clear();
        await TvRowLock.LockAsync(db, tvId, CancellationToken.None);
        var tv = await db.Tvs.SingleOrDefaultAsync(t => t.Id == tvId, CancellationToken.None);
        if (tv is null || tv.AgentSlug != formerSlug || tv.NearbyId != pc.NearbyId || !isCurrent()
            || await db.IsJoinedAsync(tvId, CancellationToken.None) || !await linked.CanMoveAsync(ownerId, tv, pc.AgentSlug, CancellationToken.None))
        {
            return false;
        }

        var now = time.GetUtcNow();
        tv.Park(null, ownerId, now);
        tv.TakePc(pc.AgentSlug, pc.NearbyId, ownerId, now);
        await PublishAccessRemovedAsync(formerSlug, null, CancellationToken.None);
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
        await watcher.SynchronizeBindingAsync(db, tv, resolver, watcher.Announce);
        return true;
    }

    /// <summary>After a switch, whatever its end: the PC gets the settings of the TV it has now, or the ones of a PC without a TV.</summary>
    public Task AlignAfterSwitchAsync(string agentSlug) => ReconcileCleanupAsync(agentSlug, CancellationToken.None);

    /// <summary>
    /// Locks the rows and reads them again. <c>MayTake</c>: the PC still has the expected TV, or none, and <paramref name="tvId"/> may
    /// take it. Only the account that paired the PC takes it from a TV, or gives it to one; with neither, who asks was checked before.
    /// </summary>
    private async Task<(bool MayTake, ConfiguredTv? Former, ConfiguredTv? Taking)> LockForSwitchAsync(
        Guid? tvId, string agentSlug, FormerTv? expected, Guid userId, Func<bool> isCurrent)
    {
        // What this request read before the lock would hide what another one wrote.
        db.ChangeTracker.Clear();
        foreach (var row in new[] { tvId, expected?.Id }.OfType<Guid>().Distinct().Order())
        {
            await TvRowLock.LockAsync(db, row, CancellationToken.None);
        }

        var former = await db.Tvs.SingleOrDefaultAsync(t => t.AgentSlug == agentSlug, CancellationToken.None);
        var taking = tvId is null ? null : await db.Tvs.SingleOrDefaultAsync(t => t.Id == tvId, CancellationToken.None);
        var mayTake = isCurrent() && former?.Id == expected?.Id && former?.NearbyId == expected?.NearbyId
            && (tvId is not { } id || (taking is { AgentSlug: null } && taking.OwnerId == userId && !await db.IsJoinedAsync(id, CancellationToken.None)))
            && ((tvId is null && former is null) || await linked.IsLinkedAsync(userId, agentSlug, CancellationToken.None));
        return (mayTake, former, taking);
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
