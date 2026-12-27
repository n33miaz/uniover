using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>The rows <see cref="HouseholdService"/> reads before a change. The caller owns the context and the transaction.</summary>
internal static class HouseholdServiceQueries
{
    public static Task<bool> IsInHouseholdAsync(IdentityDbContext db, Guid userId, CancellationToken ct) =>
        db.HouseholdMembers.AnyAsync(m => m.UserId == userId && m.RemovedAt == null, ct);

    public static Task<HouseholdMember?> ActiveMemberAsync(IdentityDbContext db, Guid householdId, Guid userId, CancellationToken ct) =>
        db.HouseholdMembers.SingleOrDefaultAsync(m => m.HouseholdId == householdId && m.UserId == userId && m.RemovedAt == null, ct);

    public static IQueryable<HouseholdInvite> Pending(IdentityDbContext db, Guid householdId, DateTimeOffset now) =>
        db.HouseholdInvites.Where(i => i.HouseholdId == householdId && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now);

    public static Task<Household?> LockAsync(IdentityDbContext db, Guid householdId, CancellationToken ct) =>
        db.Households
            .FromSqlInterpolated($"SELECT * FROM identity.households WHERE id = {householdId} AND deleted_at IS NULL FOR UPDATE")
            .SingleOrDefaultAsync(ct);

    /// <summary>The household of the account, locked, and its member row read after the lock.</summary>
    public static async Task<(Household Household, HouseholdMember Member)?> FindAsync(IdentityDbContext db, Guid userId, CancellationToken ct)
    {
        var id = await db.HouseholdMembers.Where(m => m.UserId == userId && m.RemovedAt == null)
            .Select(m => (Guid?)m.HouseholdId).SingleOrDefaultAsync(ct);
        return id is { } householdId
            && await LockAsync(db, householdId, ct) is { } household
            && await ActiveMemberAsync(db, householdId, userId, ct) is { } member
                ? (household, member)
                : null;
    }
}
