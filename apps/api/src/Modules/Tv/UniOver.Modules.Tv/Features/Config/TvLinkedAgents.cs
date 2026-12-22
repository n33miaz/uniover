using System.Security.Claims;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;

namespace UniOver.Modules.Tv.Features.Config;

/// <summary>
/// The PCs an account paired and did not remove, whatever its role (ADR 0043). Listing, searching, choosing and binding only
/// ever reach these: the PC of a TV shared with the account stays with whoever paired it.
/// </summary>
internal sealed class TvLinkedAgents(IAgentDirectory directory)
{
    public async Task<IReadOnlySet<string>> SlugsAsync(Guid userId, CancellationToken cancellationToken) =>
        (await directory.ListActivePairedByAsync(userId, cancellationToken)).Select(a => a.Slug).ToHashSet(StringComparer.Ordinal);

    public async Task<bool> IsLinkedAsync(Guid userId, string agentSlug, CancellationToken cancellationToken) =>
        (await SlugsAsync(userId, cancellationToken)).Contains(agentSlug);

    /// <summary>
    /// A TV belongs to the account that paired its PC, so it only moves between PCs of that account. The current PC may
    /// already be removed: its account still takes the TV to a new one.
    /// </summary>
    public async Task<bool> CanMoveAsync(Guid userId, string currentSlug, string newSlug, CancellationToken cancellationToken) =>
        await IsLinkedAsync(userId, newSlug, cancellationToken)
        && await directory.WasPairedByAsync(userId, currentSlug, cancellationToken);

    /// <summary>What <c>POST /pair</c> asks; the role makes no difference to the answer.</summary>
    public Task<bool> CanSearchAsync(Guid userId, bool isAdministrator, string agentSlug, CancellationToken cancellationToken) =>
        IsLinkedAsync(userId, agentSlug, cancellationToken);

    /// <summary>Only the exact administrator role counts; anything else gets the narrow rule.</summary>
    public static bool IsAdministrator(ClaimsPrincipal principal) =>
        string.Equals(AccountRoles.Of(principal), AccountRoles.Owner, StringComparison.Ordinal);
}
