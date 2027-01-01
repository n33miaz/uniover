using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.AcceptGuestInvite;

/// <summary>
/// The one place that decides whether an invite can be used, for the preview and for the acceptance. It only reads. The acceptance
/// asks the two questions at different moments (the second one inside its transaction) and still claims the invite on its own.
/// </summary>
internal sealed record UsableGuestInvite(GuestInvite Invite, IReadOnlyList<string> Permissions)
{
    /// <summary>The invite of this secret, or null when it is malformed, unknown, used, revoked or expired.</summary>
    public static async Task<UsableGuestInvite?> FindAsync(
        IdentityDbContext db, string? secret, TimeProvider time, CancellationToken cancellationToken)
    {
        var tokenHash = SecretTokens.Hash(secret);
        if (tokenHash is null)
        {
            return null;
        }

        var invite = await db.GuestInvites.AsNoTracking().SingleOrDefaultAsync(i => i.TokenHash == tokenHash, cancellationToken);
        if (invite is null || invite.StatusAt(time.GetUtcNow()) != InviteStatus.Pending)
        {
            return null;
        }

        // As permissões do convite entram na conta como estão, mas só se ainda passam nas regras (uma lista adulterada no
        // banco, ou com permissão que já saiu do catálogo, não vira conta). Falha fechada, igual a um convite inválido.
        var permissions = PermissionRules.Validate(invite.Permissions);
        return permissions.IsValid ? new UsableGuestInvite(invite, permissions.Permissions) : null;
    }

    /// <summary>
    /// An administrator who lost the power, or a permission of the list, gives nothing any more: their link dies with it. The owner
    /// always may, and an account that no longer exists keeps what it left.
    /// </summary>
    public async Task<bool> CreatorMayStillGiveAsync(IdentityDbContext db, CancellationToken cancellationToken) =>
        !await db.Users.AnyAsync(u => u.Id == Invite.CreatedBy, cancellationToken)
        || await PeopleAuthority.MayGiveAsync(db, Invite.CreatedBy, Permissions, cancellationToken);
}
