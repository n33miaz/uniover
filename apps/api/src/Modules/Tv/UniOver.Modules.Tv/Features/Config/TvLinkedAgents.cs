using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Config;

/// <summary>
/// The PCs an account is linked to: the ones it paired, plus the PC of each TV it is a member of (a TV shared with it).
/// Listing, scanning and binding a PC to a TV only ever reach these: a PC another person of the home paired stays theirs.
/// </summary>
internal sealed class TvLinkedAgents(IAgentDirectory directory, TvDbContext db)
{
    public async Task<IReadOnlySet<string>> SlugsAsync(Guid userId, CancellationToken cancellationToken)
    {
        var own = await directory.ListActivePairedByAsync(userId, cancellationToken);
        var shared = await db.TvMembers.AsNoTracking()
            .Where(m => m.UserId == userId)
            .Join(db.Tvs.AsNoTracking(), m => m.TvId, t => t.Id, (m, t) => t.AgentSlug)
            .ToListAsync(cancellationToken);
        return own.Select(a => a.Slug).Concat(shared).ToHashSet(StringComparer.Ordinal);
    }

    public async Task<bool> IsLinkedAsync(Guid userId, string agentSlug, CancellationToken cancellationToken) =>
        (await SlugsAsync(userId, cancellationToken)).Contains(agentSlug);

    /// <summary>
    /// The PCs an account may search with and switch to another TV. The administrator keeps every linked PC; any other
    /// account only reaches the PCs it paired and did not remove, because a shared PC drives the TV of other people too.
    /// </summary>
    public async Task<IReadOnlySet<string>> SearchableSlugsAsync(Guid userId, bool isAdministrator, CancellationToken cancellationToken) =>
        isAdministrator
            ? await SlugsAsync(userId, cancellationToken)
            : (await directory.ListActivePairedByAsync(userId, cancellationToken)).Select(a => a.Slug).ToHashSet(StringComparer.Ordinal);

    public async Task<bool> CanSearchAsync(Guid userId, bool isAdministrator, string agentSlug, CancellationToken cancellationToken) =>
        (await SearchableSlugsAsync(userId, isAdministrator, cancellationToken)).Contains(agentSlug);

    /// <summary>Only the exact administrator role counts; anything else gets the narrow rule.</summary>
    public static bool IsAdministrator(ClaimsPrincipal principal) =>
        string.Equals(AccountRoles.Of(principal), AccountRoles.Owner, StringComparison.Ordinal);
}
