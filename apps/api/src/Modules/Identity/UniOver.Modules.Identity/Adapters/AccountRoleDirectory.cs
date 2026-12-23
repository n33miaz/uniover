using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Adapters;

/// <summary>Responde o papel das contas lendo a coluna que também vira a claim de papel do token.</summary>
internal sealed class AccountRoleDirectory(IdentityDbContext db) : IAccountRoleDirectory
{
    public async Task<IReadOnlyCollection<Guid>> OwnersAmongAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(userIds);

        if (userIds.Count == 0)
        {
            return [];
        }

        var ids = userIds.ToArray();
        return await db.Users.AsNoTracking()
            .Where(u => ids.Contains(u.Id) && u.Role == AccountRoles.Owner)
            .Select(u => u.Id)
            .ToListAsync(cancellationToken);
    }

    public Task<bool> PredatesInvitesOrHoldsModuleAsync(Guid userId, string modulePermission, CancellationToken cancellationToken = default) =>
        db.Users.AsNoTracking().AnyAsync(
            u => u.Id == userId
                && (u.PredatesModuleInvites || db.UserGrants.Any(g => g.UserId == userId && g.Permission == modulePermission)),
            cancellationToken);

    public async Task<IReadOnlyList<ModuleAccount>> ListWithModuleAsync(string modulePermission, CancellationToken cancellationToken = default) =>
        await db.Users.AsNoTracking()
            .Where(u => u.DisabledAt == null)
            .Where(u => u.Role == AccountRoles.Owner || u.PredatesModuleInvites
                || db.UserGrants.Any(g => g.UserId == u.Id && g.Permission == modulePermission))
            .OrderBy(u => u.Id)
            .Select(u => new ModuleAccount(
                u.Id, u.Role == AccountRoles.Owner, db.GuestInvites.Any(i => i.UsedBy == u.Id && i.TvIds.Length > 0)))
            .ToListAsync(cancellationToken);
}
