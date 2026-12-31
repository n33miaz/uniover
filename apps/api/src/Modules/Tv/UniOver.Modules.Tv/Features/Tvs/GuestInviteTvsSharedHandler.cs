using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Shares the TVs of an accepted invite with the new account (ADR 0043, step c). A TV that no longer belongs to who invited is
/// skipped and the others are shared. Delivery is "at least once", and the state itself makes a repeat harmless: under the lock
/// of every change of membership, a TV the account already has is skipped, and so is one a person took it out of meanwhile. The
/// inbox alone would not cover the second case when the first delivery is the late one.
/// The last conversion of implicit access leaves out an account invited with a list of TVs. A database converted before that rule
/// may hold a membership in the default TV for it: the invite says which TVs are shared, so that membership goes away here.
/// </summary>
internal sealed partial class GuestInviteTvsSharedHandler(
    TvDbContext db, ITvOwnership ownership, IEventBus events, TimeProvider time,
    ILogger<GuestInviteTvsSharedHandler> logger)
    : IIntegrationEventHandler<GuestInviteTvsShared>
{
    public async Task HandleAsync(GuestInviteTvsShared integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);

        var userId = integrationEvent.UserId;
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);

        // Removed from its last TV before this delivery: the removal is newer than the invite and stays.
        if (await db.TvMemberOptOuts.AsNoTracking().AnyAsync(o => o.UserId == userId, cancellationToken))
        {
            return;
        }

        // A TV named in the invite may have been joined to another record since.
        var named = integrationEvent.TvIds;
        var joined = await db.TvJoins.AsNoTracking().Where(j => named.Contains(j.FromId))
            .ToDictionaryAsync(j => j.FromId, j => j.IntoId, cancellationToken);
        Guid[] invited = [.. named.Select(id => joined.GetValueOrDefault(id, id)).Distinct()];
        var owned = await ownership.OwnedAmongAsync(integrationEvent.InvitedBy, invited, cancellationToken);
        if (owned.Count < invited.Length)
        {
            LogSkipped(logger, invited.Length - owned.Count);
        }

        var settled = await db.TvMembers.AsNoTracking().Where(m => m.UserId == userId).Select(m => m.TvId)
            .Union(db.TvMemberRemovals.AsNoTracking().Where(r => r.UserId == userId).Select(r => r.TvId))
            .ToListAsync(cancellationToken);
        var shared = owned.Except(settled).ToList();
        var mistaken = await ConvertedOutsideInviteAsync(userId, owned, cancellationToken);
        if (shared.Count == 0 && mistaken.Count == 0)
        {
            return;
        }

        var now = time.GetUtcNow();
        foreach (var (member, agentSlug) in mistaken)
        {
            db.TvMembers.Remove(member);
            await TvMembershipLedger.ForgetChoicesAsync(db, member.TvId, [userId], cancellationToken);
            await events.PublishAsync(new TvDirectAccessRemoved(IdGenerator.NewId(), now, agentSlug, [userId]), cancellationToken);
        }

        if (shared.Count == 0 && !await HasOtherAsync(userId, [.. mistaken.Select(m => m.Member.TvId)], cancellationToken))
        {
            // Without the mark, the version before this rule would give the default TV back.
            db.TvMemberOptOuts.Add(TvMemberOptOut.Create(userId, now));
        }

        var added = shared.Select(tvId => TvMember.Create(tvId, userId, now, TvMemberSources.Invite, integrationEvent.InvitedBy)).ToList();
        db.TvMembers.AddRange(added);
        // As with a share link, who acted is the account that accepted.
        TvMembershipLedger.Record(db, TvCommandNames.MemberRemove, mistaken.Select(m => m.Member), userId, client: null, now);
        TvMembershipLedger.Record(db, TvCommandNames.MemberAdd, added, userId, client: null, now);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>The memberships of the account that only the conversion created (same instant) on a TV the invite does not share.</summary>
    private async Task<List<(TvMember Member, string AgentSlug)>> ConvertedOutsideInviteAsync(
        Guid userId, IReadOnlyCollection<Guid> owned, CancellationToken cancellationToken)
    {
        var rows = await db.TvMembers
            .Where(m => m.UserId == userId && !owned.Contains(m.TvId)
                && db.TvMemberConversions.Any(c => c.TvId == m.TvId && c.UserId == m.UserId && c.CreatedAt == m.AddedAt))
            .Join(db.Tvs.Where(t => t.AgentSlug != null), m => m.TvId, t => t.Id, (m, t) => new { Member = m, t.AgentSlug })
            .ToListAsync(cancellationToken);
        return [.. rows.Select(r => (r.Member, r.AgentSlug!))];
    }

    private Task<bool> HasOtherAsync(Guid userId, IReadOnlyCollection<Guid> leaving, CancellationToken cancellationToken) =>
        db.TvMembers.AsNoTracking().AnyAsync(m => m.UserId == userId && !leaving.Contains(m.TvId), cancellationToken);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Convite aceito: {Skipped} TV(s) não são mais de quem convidou e não foram compartilhadas.")]
    private static partial void LogSkipped(ILogger logger, int skipped);
}
