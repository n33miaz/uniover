using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>What a family adds in a PC to what the account already had there: never a scope it has by a link.</summary>
/// <param name="Until">The first instant without them; null = no end.</param>
internal sealed record PcFamilyShare(PcMemberScopes Scopes, DateTimeOffset? Until)
{
    public bool IsInForce(DateTimeOffset now) => Until is not { } until || now < until;
}

/// <summary>
/// The PCs an account receives from the families it is in (ADR 0058). With <see cref="DevicesModuleOptions.Family"/> off nobody is asked.
/// </summary>
internal sealed class PcFamily(IFamilyAccess access, IAccessGrants grants, IOptions<DevicesModuleOptions> options)
{
    public bool IsOn => options.Value.Family;

    /// <summary>In force now, from the memory of the permissions.</summary>
    public async Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(Guid userId, CancellationToken cancellationToken) =>
        IsOn ? await access.ReceivedAsync(userId, AccessPermissions.PcModule, cancellationToken) : [];

    /// <summary>The permission stored in the account: the one that comes with what is received serves nothing else.</summary>
    public Task<bool> HasOwnAsync(Guid userId, string permission, CancellationToken cancellationToken) =>
        grants.HasOwnAsync(userId, permission, cancellationToken);

    /// <summary>
    /// What is received in one PC, or null. <paramref name="holderId"/> is who paired it, read from the database: a PC that changed holder
    /// is no longer shared. A holder has one family, so everything received in a PC ends together.
    /// </summary>
    public static PcFamilyShare? In(IReadOnlyList<ReceivedAccess> received, Guid agentId, Guid holderId)
    {
        var here = received.Where(r => r.HolderId == holderId && (r.ItemId is null || r.ItemId == agentId)).ToList();
        var scopes = here.Aggregate(PcMemberScopes.None, (all, r) => all | PcMemberScopeNames.Known(r.Scopes));
        return scopes == PcMemberScopes.None ? null : new PcFamilyShare(scopes, here[0].Until);
    }
}

/// <summary>The PCs an account can give to its family: the ones it paired.</summary>
internal sealed class PcShareableThings(DevicesDbContext db) : IShareableThings
{
    public string ModulePermission => AccessPermissions.PcModule;

    public async Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking()
            .Where(a => a.PairedBy == holderId && a.RevokedAt == null)
            .OrderBy(a => a.CreatedAt)
            .Select(a => new ShareableThing(a.Id, a.Name))
            .ToListAsync(cancellationToken);
}
