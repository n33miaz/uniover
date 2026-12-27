using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Adapters;

/// <summary>
/// O <see cref="IAgentDirectory"/> sobre o banco do Devices. Projeta só os quatro campos do contrato: o hash do token e
/// o resto da linha nunca são nem lidos para fora do módulo.
/// </summary>
internal sealed class EfAgentDirectory(DevicesDbContext db, IAccessGrants grants, PcFamily family) : IAgentDirectory
{
    public async Task<AgentListing?> FindAsync(string slug, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(slug))
        {
            return null;
        }

        return await db.Agents.AsNoTracking()
            .Where(a => a.Slug == slug)
            .Select(a => new AgentListing(a.Slug, a.Name, a.Platform, a.RevokedAt != null))
            .SingleOrDefaultAsync(cancellationToken);
    }

    public async Task<IReadOnlyList<AgentListing>> ListActiveAsync(CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking()
            .Where(a => a.RevokedAt == null)
            .OrderBy(a => a.CreatedAt)
            .Select(a => new AgentListing(a.Slug, a.Name, a.Platform, false))
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<AgentListing>> ListActivePairedByAsync(Guid userId, CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking()
            .Where(a => a.RevokedAt == null && a.PairedBy == userId)
            .OrderBy(a => a.CreatedAt)
            .Select(a => new AgentListing(a.Slug, a.Name, a.Platform, false))
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyList<AgentListing>> ListActiveSharedWithAsync(Guid userId, CancellationToken cancellationToken = default) =>
        (await ListActiveOfAccountAsync(userId, cancellationToken)).Shared;

    // The query of the members leaves out the access that ended. Losing the PC module ends the use of every PC shared by a link (ADR 0050,
    // item 7). A PC of the family comes with the permission; one with an end is not listed, because the TV connected through it would stay.
    public async Task<AccountAgents> ListActiveOfAccountAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var received = (await family.ReceivedAsync(userId, cancellationToken)).Where(r => r.Until is null).ToList();
        var holders = received.Select(r => r.HolderId).Distinct().ToList();
        var agents = await db.Agents.AsNoTracking()
            .Where(a => a.RevokedAt == null && (a.PairedBy == userId || holders.Contains(a.PairedBy)
                || db.PcMembers.Any(m => m.AgentId == a.Id && m.UserId == userId && (m.Scopes & PcMemberScopes.Control) != 0)))
            .OrderBy(a => a.CreatedAt)
            .Select(a => new
            {
                a.Id,
                a.PairedBy,
                ByLink = db.PcMembers.Any(m => m.AgentId == a.Id && m.UserId == userId && (m.Scopes & PcMemberScopes.Control) != 0),
                Listing = new AgentListing(a.Slug, a.Name, a.Platform, false),
            })
            .ToListAsync(cancellationToken);
        var others = agents.Where(a => a.PairedBy != userId).ToList();
        var byLink = others.Exists(a => a.ByLink) && await grants.HasOwnAsync(userId, AccessPermissions.PcModule, cancellationToken);
        var byFamily = received.Count > 0 && await grants.HasAsync(userId, AccessPermissions.PcModule, cancellationToken);
        return new AccountAgents(
            [.. agents.Where(a => a.PairedBy == userId).Select(a => a.Listing)],
            [.. others
                .Where(a => (byLink && a.ByLink)
                    || (byFamily && PcFamily.In(received, a.Id, a.PairedBy)?.Scopes.HasFlag(PcMemberScopes.Control) == true))
                .Select(a => a.Listing)]);
    }

    // One row per slug, kept after the removal: whoever that row names is the answer.
    public async Task<bool> WasPairedByAsync(Guid userId, string slug, CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking().AnyAsync(a => a.Slug == slug && a.PairedBy == userId, cancellationToken);

    public async Task<IReadOnlyList<string>> ListSlugsPairedByAsync(Guid userId, CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking()
            .Where(a => a.PairedBy == userId)
            .Select(a => a.Slug)
            .ToListAsync(cancellationToken);

    public async Task<IReadOnlyDictionary<Guid, IReadOnlyList<string>>> ListSlugsPairedByAsync(
        IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(userIds);
        if (userIds.Count == 0)
        {
            return new Dictionary<Guid, IReadOnlyList<string>>();
        }

        var agents = await db.Agents.AsNoTracking()
            .Where(a => userIds.Contains(a.PairedBy))
            .Select(a => new { a.PairedBy, a.Slug })
            .ToListAsync(cancellationToken);
        return agents.GroupBy(a => a.PairedBy).ToDictionary(g => g.Key, IReadOnlyList<string> (g) => [.. g.Select(a => a.Slug)]);
    }
}
