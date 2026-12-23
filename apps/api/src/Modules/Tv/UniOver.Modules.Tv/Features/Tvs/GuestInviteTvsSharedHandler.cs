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
/// </summary>
internal sealed partial class GuestInviteTvsSharedHandler(
    TvDbContext db, ITvOwnership ownership, IAccountRoleDirectory roles, IEventBus events, TimeProvider time,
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

        var owned = await ownership.OwnedAmongAsync(integrationEvent.InvitedBy, integrationEvent.TvIds, cancellationToken);
        if (owned.Count < integrationEvent.TvIds.Count)
        {
            LogSkipped(logger, integrationEvent.TvIds.Count - owned.Count);
        }

        var settled = await db.TvMembers.AsNoTracking().Where(m => m.UserId == userId).Select(m => m.TvId)
            .Union(db.TvMemberRemovals.AsNoTracking().Where(r => r.UserId == userId).Select(r => r.TvId))
            .ToListAsync(cancellationToken);
        var shared = owned.Except(settled).ToList();
        if (shared.Count == 0)
        {
            return;
        }

        var now = time.GetUtcNow();
        await CloseDefaultTvIfLostAsync(userId, shared, now, cancellationToken);
        db.TvMembers.AddRange(shared.Select(tvId => TvMember.Create(tvId, userId, now)));
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>
    /// Until this delivery the account followed the default TV. With a first membership elsewhere it no longer does, so a direct
    /// channel it opened to the PC of the default TV has to close, as in any other change of members.
    /// </summary>
    private async Task CloseDefaultTvIfLostAsync(Guid userId, List<Guid> shared, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var defaultTv = await db.Tvs.AsNoTracking().Where(t => t.IsDefault)
            .Select(t => new { t.Id, t.AgentSlug }).FirstOrDefaultAsync(cancellationToken);
        if (defaultTv is null || shared.Contains(defaultTv.Id))
        {
            return;
        }

        var lost = await TvMembershipLedger.FirstMembershipsAsync(db, shared[0], [userId], roles, cancellationToken);
        if (lost.Count > 0)
        {
            await events.PublishAsync(new TvDirectAccessRemoved(IdGenerator.NewId(), now, defaultTv.AgentSlug, lost), cancellationToken);
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Convite aceito: {Skipped} TV(s) não são mais de quem convidou e não foram compartilhadas.")]
    private static partial void LogSkipped(ILogger logger, int skipped);
}
