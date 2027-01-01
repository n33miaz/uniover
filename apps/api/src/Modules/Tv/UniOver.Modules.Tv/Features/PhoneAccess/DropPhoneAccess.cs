using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>
/// <c>Status</c>: <c>ok</c> (the PC confirmed that it no longer has the permission) or <c>pending</c> (it is away or did not confirm yet:
/// the order is stored and goes again by itself, and until then this TV gives no other permission to this PC).
/// </summary>
internal sealed record DropPhoneAccessResponse(string Status);

/// <summary>Takes back from a PC the permission of the phone. Who owns the TV may always do it, also when the PC no longer reaches them.</summary>
internal sealed class DropPhoneAccessHandler(TvDbContext db, PhoneAccessDrops drops, ITvCommandAudit audit, TimeProvider time)
{
    /// <summary>Null when nothing of this TV was given to this PC.</summary>
    public async Task<DropPhoneAccessResponse?> DropAsync(
        TvCommandOrigin origin, Guid tvId, string agentSlug, CancellationToken cancellationToken)
    {
        var given = db.TvPhoneAccess.Where(a => a.TvId == tvId && a.AgentSlug == agentSlug);
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            await TvRowLock.LockAsync(db, tvId, cancellationToken);
            if (!await given.AnyAsync(cancellationToken))
            {
                return null;
            }

            await PhoneAccessRows.QueueDropAsync(db, given, time.GetUtcNow(), cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        // The app may go away: the order is stored and is carried out anyway.
        await drops.DeliverAsync(agentSlug, origin, CancellationToken.None);
        if (!await given.AnyAsync(a => a.DropAt != null, CancellationToken.None))
        {
            return new(PhoneAccess.Ok);
        }

        await audit.RecordAsync(
            CommandAuditEntry.Create(
                origin.UserId, agentSlug, TvCommandNames.AccessDrop, null, ok: false, PhoneAccess.Pending, latencyMs: null, origin.Client,
                time.GetUtcNow(), tvId),
            CancellationToken.None);
        return new(PhoneAccess.Pending);
    }
}
