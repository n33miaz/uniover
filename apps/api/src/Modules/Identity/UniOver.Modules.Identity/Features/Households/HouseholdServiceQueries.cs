using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>The rows <see cref="HouseholdService"/> reads before a change. The caller owns the context and the transaction.</summary>
internal static class HouseholdServiceQueries
{
    public static Task<HouseholdMember?> ActiveMemberAsync(IdentityDbContext db, Guid householdId, Guid userId, CancellationToken ct) =>
        db.HouseholdMembers.SingleOrDefaultAsync(m => m.HouseholdId == householdId && m.UserId == userId && m.RemovedAt == null, ct);

    /// <summary>Those that can still be accepted: neither the link nor the access it gives, when its end is fixed, is over.</summary>
    public static IQueryable<HouseholdInvite> Open(IQueryable<HouseholdInvite> invites, DateTimeOffset now) =>
        invites.Where(i => i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now && (i.Until == null || i.Until > now));

    public static IQueryable<HouseholdInvite> Pending(IdentityDbContext db, Guid householdId, DateTimeOffset now) =>
        Open(db.HouseholdInvites, now).Where(i => i.HouseholdId == householdId);

    public static Task<Household?> LockAsync(IdentityDbContext db, Guid householdId, CancellationToken ct) =>
        db.Households
            .FromSqlInterpolated($"SELECT * FROM identity.households WHERE id = {householdId} AND deleted_at IS NULL FOR UPDATE")
            .SingleOrDefaultAsync(ct);

    /// <summary>The one the account holds.</summary>
    public static Task<Household?> LockOwnAsync(IdentityDbContext db, Guid ownerId, CancellationToken ct) =>
        db.Households
            .FromSqlInterpolated($"SELECT * FROM identity.households WHERE owner_user_id = {ownerId} AND deleted_at IS NULL FOR UPDATE")
            .SingleOrDefaultAsync(ct);
}
