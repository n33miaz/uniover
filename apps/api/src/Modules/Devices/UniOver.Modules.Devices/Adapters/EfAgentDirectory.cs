using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Adapters;

/// <summary>
/// O <see cref="IAgentDirectory"/> sobre o banco do Devices. Projeta só os quatro campos do contrato: o hash do token e
/// o resto da linha nunca são nem lidos para fora do módulo.
/// </summary>
internal sealed class EfAgentDirectory(DevicesDbContext db) : IAgentDirectory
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

    // One row per slug, kept after the removal: whoever that row names is the answer.
    public async Task<bool> WasPairedByAsync(Guid userId, string slug, CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking().AnyAsync(a => a.Slug == slug && a.PairedBy == userId, cancellationToken);

    public async Task<IReadOnlyList<string>> ListSlugsPairedByAsync(Guid userId, CancellationToken cancellationToken = default) =>
        await db.Agents.AsNoTracking()
            .Where(a => a.PairedBy == userId)
            .Select(a => a.Slug)
            .ToListAsync(cancellationToken);
}
