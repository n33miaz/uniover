using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

/// <summary>Whether an account may manage another one.</summary>
internal enum PersonAccess
{
    Allowed,

    /// <summary>No guest account has this id (the owner falls here too, as always).</summary>
    NotFound,

    /// <summary>The account exists, but is not for who asks: themselves or another administrator.</summary>
    Protected,
}

/// <summary>
/// The reach of who manages people (ADR 0051), read from the database at the moment of the change. The owner manages every guest
/// account. An administrator manages the guest accounts that are neither administrators nor themselves, and gives only what they have.
/// </summary>
internal static class PeopleAuthority
{
    /// <param name="target">The account as it is now, preferably locked by the caller, so that it cannot become an administrator meanwhile.</param>
    public static async Task<PersonAccess> CheckAsync(IdentityDbContext db, Guid actorId, User? target, CancellationToken cancellationToken)
    {
        if (target is null || target.Role != AccountRoles.Guest)
        {
            return PersonAccess.NotFound;
        }

        // Refused before the account that acts is locked: two administrators acting on each other would each hold their target and wait
        // for the other.
        if (target.IsPeopleManager || target.Id == actorId)
        {
            return await db.Users.AnyAsync(u => u.Id == actorId && u.Role == AccountRoles.Owner, cancellationToken)
                ? PersonAccess.Allowed
                : PersonAccess.Protected;
        }

        var actor = await ActorAsync(db, actorId, cancellationToken);
        return IsOwner(actor) || Manages(actor) ? PersonAccess.Allowed : PersonAccess.Protected;
    }

    public static async Task<PersonAccess> CheckAsync(IdentityDbContext db, Guid actorId, Guid targetId, CancellationToken cancellationToken) =>
        await CheckAsync(db, actorId, await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == targetId, cancellationToken), cancellationToken);

    /// <summary>
    /// Whether the account may give all of <paramref name="permissions"/> now: the owner always; an administrator only what is in force
    /// in their own account.
    /// </summary>
    public static async Task<bool> MayGiveAsync(
        IdentityDbContext db, Guid actorId, IReadOnlyCollection<string> permissions, CancellationToken cancellationToken)
    {
        var actor = await ActorAsync(db, actorId, cancellationToken);
        if (IsOwner(actor))
        {
            return true;
        }

        if (!Manages(actor))
        {
            return false;
        }

        var held = PermissionRules.Effective(
            await db.UserGrants.AsNoTracking().Where(g => g.UserId == actorId).Select(g => g.Permission).ToListAsync(cancellationToken));
        return permissions.All(p => held.Contains(p, StringComparer.Ordinal));
    }

    /// <summary>
    /// Withdraws the pending invites of an account that gives nothing any more. The caller already holds the lock of the account in the
    /// same transaction: the account first and its invites after, the order the acceptance follows too.
    /// </summary>
    public static Task WithdrawInvitesAsync(IdentityDbContext db, Guid creatorId, DateTimeOffset now, CancellationToken cancellationToken) =>
        db.GuestInvites
            .Where(i => i.CreatedBy == creatorId && i.UsedAt == null && i.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, now), cancellationToken);

    private static bool IsOwner(User? actor) => actor?.Role == AccountRoles.Owner;

    private static bool Manages(User? actor) => actor is { IsPeopleManager: true, IsBlocked: false };

    /// <summary>
    /// The account that acts. An administrator is read under a shared lock: inside a transaction, taking the power away waits for the
    /// change in progress, or the change sees it gone.
    /// </summary>
    private static async Task<User?> ActorAsync(IdentityDbContext db, Guid actorId, CancellationToken cancellationToken)
    {
        var actor = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == actorId, cancellationToken);
        return actor is not { IsPeopleManager: true }
            ? actor
            : await db.Users.FromSqlInterpolated($"SELECT * FROM identity.users WHERE id = {actorId} FOR SHARE")
                .AsNoTracking().SingleOrDefaultAsync(cancellationToken);
    }
}

/// <summary>Requires the owner or an administrator of people.</summary>
internal sealed class PeopleManagerRequirement : IAuthorizationRequirement;

internal sealed class PeopleManagerHandler(AccessGrantsService grants) : AuthorizationHandler<PeopleManagerRequirement>
{
    protected override async Task HandleRequirementAsync(AuthorizationHandlerContext context, PeopleManagerRequirement requirement)
    {
        ArgumentNullException.ThrowIfNull(context);

        var role = AccountRoles.Of(context.User);
        if (context.User.Identity?.IsAuthenticated == true
            && (role == AccountRoles.Owner
                || (role == AccountRoles.Guest
                    && Guid.TryParse(context.User.FindFirst(UniOverAuth.SubjectClaim)?.Value, out var userId)
                    && await grants.ManagesPeopleAsync(userId))))
        {
            context.Succeed(requirement);
        }
    }
}

internal static class PeopleManagerPolicyExtensions
{
    public static AuthorizationPolicyBuilder RequirePeopleManager(this AuthorizationPolicyBuilder builder) =>
        builder
            .RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest)
            .RequireActiveAccount()
            .AddRequirements(new PeopleManagerRequirement());
}
