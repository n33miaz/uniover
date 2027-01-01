using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>A PC that is about to go to another TV of its account: the id the PC gives to it, and the record that has the PC now.</summary>
/// <param name="FormerKind">The kind of TV the PC has, as its agent tells before the switch.</param>
internal sealed record PcHandover(string AgentSlug, string NearbyId, FormerTv? Former, string? FormerKind);

/// <summary>The TV that the PC leaves, and the id that brings the PC back to it.</summary>
internal sealed record FormerTv(Guid Id, string NearbyId);

internal sealed partial class ManageTvsHandler
{
    /// <summary>
    /// Before the PC is told to go to <paramref name="tvId"/>: the TV it has is parked, so that a lost answer, or a process that stops,
    /// never leaves that TV naming a PC that may be on another one. False, with nothing written, when what was decided no longer holds:
    /// then the PC must not be told.
    /// </summary>
    /// <param name="isCurrent">Asked under the lock: no other switch of this PC began meanwhile.</param>
    public async Task<bool> LeaveAsync(Guid tvId, PcHandover pc, Guid userId, Func<bool> isCurrent)
    {
        ConfiguredTv? former;
        await using (var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None))
        {
            (var mayTake, former, _) = await LockForSwitchAsync(tvId, pc.AgentSlug, pc.Former, userId, isCurrent);
            if (!mayTake)
            {
                return false;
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
    public async Task<bool> TakePcAsync(Guid tvId, string agentSlug, string nearbyId, Guid userId, Func<bool> isCurrent)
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

    /// <summary>After a switch, whatever its end: the PC gets the settings of the TV it has now, or the ones of a PC without a TV.</summary>
    public Task AlignAfterSwitchAsync(string agentSlug) => ReconcileCleanupAsync(agentSlug, CancellationToken.None);

    /// <summary>
    /// Locks the rows and reads them again. <c>MayTake</c>: the PC still has the expected TV, or none, and <paramref name="tvId"/> may
    /// take it.
    /// </summary>
    private async Task<(bool MayTake, ConfiguredTv? Former, ConfiguredTv? Taking)> LockForSwitchAsync(
        Guid tvId, string agentSlug, FormerTv? expected, Guid userId, Func<bool> isCurrent)
    {
        // What this request read before the lock would hide what another one wrote.
        db.ChangeTracker.Clear();
        foreach (var id in new[] { tvId, expected?.Id ?? tvId }.Distinct().Order())
        {
            await TvRowLock.LockAsync(db, id, CancellationToken.None);
        }

        var former = await db.Tvs.SingleOrDefaultAsync(t => t.AgentSlug == agentSlug, CancellationToken.None);
        var taking = await db.Tvs.SingleOrDefaultAsync(t => t.Id == tvId, CancellationToken.None);
        var mayTake = isCurrent() && former?.Id == expected?.Id && former?.NearbyId == expected?.NearbyId
            && taking is { AgentSlug: null } && taking.OwnerId == userId
            && !await db.IsJoinedAsync(tvId, CancellationToken.None)
            && await linked.IsLinkedAsync(userId, agentSlug, CancellationToken.None);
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
