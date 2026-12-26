using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Config;

/// <summary>What a PC of another account is to who asks. <c>None</c> gets the answer of a PC that does not exist.</summary>
internal enum SharedPcAccess
{
    None,
    InUse,
    Free,
}

/// <summary>
/// The PCs another account shared with this one (ADR 0050), only to connect a TV through one of them while it drives none (ADR 0043,
/// step a). Kept apart from <see cref="TvLinkedAgents"/>, which also decides moving, binding and the automatic choice of a PC: none
/// of those ever reaches a shared one. The share is read on every request.
/// </summary>
internal sealed class TvSharedPcs(
    IAgentDirectory directory, TvDbContext db, IAgentPresenceReader presence, SharedPcHolds holds, IOptions<TvModuleOptions> options)
{
    public async Task<IReadOnlyList<AgentListing>> ListAsync(Guid userId, CancellationToken cancellationToken) =>
        options.Value.OfferSharedPcs ? await directory.ListActiveSharedWithAsync(userId, cancellationToken) : [];

    /// <summary>The PCs the account paired and the ones of <see cref="ListAsync"/>, in one read.</summary>
    public async Task<AccountAgents> ListWithOwnAsync(Guid userId, CancellationToken cancellationToken) =>
        options.Value.OfferSharedPcs
            ? await directory.ListActiveOfAccountAsync(userId, cancellationToken)
            : new AccountAgents(await directory.ListActivePairedByAsync(userId, cancellationToken), []);

    public async Task<SharedPcAccess> AccessAsync(Guid userId, string slug, CancellationToken cancellationToken)
    {
        if (!(await ListAsync(userId, cancellationToken)).Any(a => a.Slug == slug))
        {
            return SharedPcAccess.None;
        }

        return await db.Tvs.AnyAsync(t => t.AgentSlug == slug, cancellationToken) || !LooksFree(userId, slug)
            ? SharedPcAccess.InUse
            : SharedPcAccess.Free;
    }

    /// <summary>
    /// The last check before the PC is changed. The PC is held first and looked at after, so of two members only one goes on. Who goes
    /// on has to end the hold or restore <c>Before</c>.
    /// </summary>
    public async Task<(SharedPcAccess Access, SharedPcHolds.Hold? Before)> TryHoldAsync(Guid userId, string slug, CancellationToken cancellationToken)
    {
        var before = holds.Of(slug);
        if (!holds.TryTake(slug, userId))
        {
            var refused = await AccessAsync(userId, slug, cancellationToken);
            return (refused == SharedPcAccess.None ? refused : SharedPcAccess.InUse, before);
        }

        var access = SharedPcAccess.None;
        try
        {
            access = await AccessAsync(userId, slug, cancellationToken);
        }
        finally
        {
            if (access != SharedPcAccess.Free)
            {
                holds.Restore(slug, userId, before);
            }
        }

        return (access, before);
    }

    /// <summary>
    /// Whether nothing says that the connector drives a TV that has no row here. Only the hello of a live session can tell; without it
    /// the PC counts as in use. The state messages say nothing more: the ones of a PC without a TV are dropped.
    /// </summary>
    public bool LooksFree(Guid userId, string slug)
    {
        if (holds.Of(slug) is { } hold && (hold.ChoseTv || hold.UserId != userId))
        {
            return hold.UserId == userId;
        }

        return presence.Get(slug) is { Connected: true, ConnectedSince: not null, HelloAt: not null } info
            && info.Host is null or { TvKind: null, TvHost: null }
            && !info.Capabilities.Contains(TvCapabilities.Remote, StringComparer.Ordinal)
            && ShortcutFamily.KindOf(info.Capabilities) is null
            && !holds.IsDriving(slug, info.SessionId);
    }

    /// <summary>Whether the account connected this TV through the PC that still drives it.</summary>
    public Task<bool> ConnectedAsync(Guid userId, Guid tvId, string slug, CancellationToken cancellationToken) =>
        db.TvMembers.AnyAsync(m => m.TvId == tvId && m.UserId == userId && m.ConnectedOn == slug, cancellationToken);
}
