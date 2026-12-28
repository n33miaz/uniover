using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Adapters;

/// <summary>Responde o papel das contas lendo a coluna que também vira a claim de papel do token.</summary>
internal sealed class AccountRoleDirectory(IdentityDbContext db) : IAccountRoleDirectory
{
    public async Task<IReadOnlyList<ModuleAccount>> ListWithModuleAsync(string modulePermission, CancellationToken cancellationToken = default) =>
        await db.Users.AsNoTracking()
            .Where(u => u.DisabledAt == null)
            .Where(u => u.Role == AccountRoles.Owner || u.PredatesModuleInvites
                || db.UserGrants.Any(g => g.UserId == u.Id && g.Permission == modulePermission))
            .OrderBy(u => u.Id)
            .Select(u => new ModuleAccount(
                u.Id, u.Role == AccountRoles.Owner, db.GuestInvites.Any(i => i.UsedBy == u.Id && i.TvIds.Length > 0)))
            .ToListAsync(cancellationToken);

    public Task<bool> IsRemovedAsync(Guid userId, CancellationToken cancellationToken = default) =>
        db.Users.AnyAsync(u => u.Id == userId && u.DisabledAt != null, cancellationToken);

    public async Task<bool> KeepsModuleAsync(Guid userId, string modulePermission, CancellationToken cancellationToken = default) =>
        PermissionCatalog.IsKnown(modulePermission)
        && await db.Users.AsNoTracking()
            .Where(u => u.Id == userId && u.DisabledAt == null && u.PausedAt == null)
            .AnyAsync(
                u => u.Role == AccountRoles.Owner
                    || (u.Role == AccountRoles.Guest && db.UserGrants.Any(g => g.UserId == u.Id && g.Permission == modulePermission)),
                cancellationToken);
}
