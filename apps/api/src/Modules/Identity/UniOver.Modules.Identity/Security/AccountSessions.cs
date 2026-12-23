using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// The one way to end every session of an account. Lock order, the same everywhere: the account row first, then the
/// session families in the order of <see cref="FamilyLock.AcquireAllAsync"/>. Whoever opens a session holds the account
/// row, and whoever renews one holds its family, so each of them either finishes before the sessions end (and is ended
/// too) or starts after and sees the change. The locks last until the caller's transaction ends.
/// </summary>
internal static class AccountSessions
{
    /// <summary>
    /// Locks the account row and returns it as it is now. The context must not be tracking the account yet, or the older
    /// copy would come back. Never compute a password hash while holding it.
    /// </summary>
    /// <remarks>
    /// <c>NO KEY UPDATE</c>, not <c>UPDATE</c>: a refresh that holds its family still has to insert a token that references
    /// this row, and a full lock would make the two wait for each other.
    /// </remarks>
    public static Task<User?> LockAccountAsync(IdentityDbContext db, Guid userId, CancellationToken cancellationToken) =>
        db.Users
            .FromSqlInterpolated($"SELECT * FROM identity.users WHERE id = {userId} FOR NO KEY UPDATE")
            .SingleOrDefaultAsync(cancellationToken);

    /// <summary>
    /// Ends the sessions of the account, except <paramref name="keep"/>, and drops every step-up confirmation. The caller
    /// already holds <see cref="LockAccountAsync"/> in the same transaction.
    /// </summary>
    public static async Task EndAllAsync(
        IdentityDbContext db, Guid userId, string reason, DateTimeOffset now, CancellationToken cancellationToken, Guid? keep = null)
    {
        var active = db.RefreshTokens.Where(t => t.UserId == userId && t.RevokedAt == null && (keep == null || t.FamilyId != keep));

        // No family can appear after this read: opening one needs the account row.
        var families = await active.Select(t => t.FamilyId).Distinct().ToListAsync(cancellationToken);
        await FamilyLock.AcquireAllAsync(db, families, cancellationToken);

        await active.ExecuteUpdateAsync(
            s => s.SetProperty(t => t.RevokedAt, now).SetProperty(t => t.RevokedReason, reason), cancellationToken);
        await db.StepUpConfirmations.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
    }
}
