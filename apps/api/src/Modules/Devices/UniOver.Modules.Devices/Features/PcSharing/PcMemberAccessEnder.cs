using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// Ends at once what a member still has open in a shared PC after the access changed: the direct channel closes, what was held is
/// released, a shutdown left counting is cancelled and the list of PCs of the account is read again. Called after the change is in the database, so it never fails the change:
/// what does not reach the agent now is done again when it comes back, or ends by the life of the channel.
/// </summary>
internal sealed class PcMemberAccessEnder(
    PcTargetCache cache, PcRtcSessions sessions, PcRtcRevoker revoker, PcHeldInputs held, PcMemberUse use, IAgentGateway gateway,
    IAgentPresenceReader presence, PcMemberShutdowns shutdowns)
{
    private const PcRtcScopes OfThePc = PcRtcScopes.Pc | PcRtcScopes.Screen | PcRtcScopes.Files;

    /// <summary>The account no longer has the PC. A channel that also carries the TV opens again with only the TV.</summary>
    public async Task EndAsync(Guid userId, Guid agentId)
    {
        cache.Forget(userId);
        use.Forget(userId, agentId);
        await CloseAsync(OpenIn(userId, agentId), s => s.Scopes.HasFlag(PcRtcScopes.Tv), "membership");
        await ReleaseAsync(held.Take(userId, agentId));
        await shutdowns.CancelAsync(userId, agentId, ended: true);
    }

    /// <summary>The account keeps the PC with fewer scopes: the channel closes and the app opens another with what is left.</summary>
    public async Task NarrowAsync(Guid userId, Guid agentId, bool withoutPower)
    {
        cache.Forget(userId);
        await CloseAsync(
            OpenIn(userId, agentId),
            // An agent from before the reason does not know it and would refuse the whole message.
            s => s.Scopes.HasFlag(PcRtcScopes.Pc)
                && presence.Get(s.AgentSlug)?.Capabilities.Contains(PcMessages.TvRtcCapability, StringComparer.Ordinal) == true,
            "scopes");
        await ReleaseAsync(held.Take(userId, agentId));
        if (withoutPower)
        {
            await shutdowns.CancelAsync(userId, agentId, ended: true);
        }
    }

    /// <summary>The PC was removed: the same for every account but <paramref name="ownerId"/>, while its connection is still up.</summary>
    public async Task EndForPcAsync(Guid agentId, string slug, Guid ownerId)
    {
        cache.Clear();
        await CloseAsync(
            [.. sessions.ForAgent(slug).Where(s => s.UserId != ownerId && (s.Scopes & OfThePc) != PcRtcScopes.None)], _ => false, "pc");
        await ReleaseAsync(held.TakeOfPc(agentId));
        await shutdowns.CancelAsync(null, agentId, ended: true);
    }

    /// <summary>The account was paused or lost the module. <see cref="PcRtcAccessListener"/> closes its channels.</summary>
    public async Task EndForAccountAsync(Guid userId)
    {
        cache.Forget(userId);
        await ReleaseAsync(held.Take(userId));
        await shutdowns.CancelAsync(userId, null, ended: true);
    }

    /// <summary>Releases what the account holds in one PC, when the access ended while the command that pressed it was on its way.</summary>
    public Task ReleaseAsync(Guid userId, Guid agentId) => ReleaseAsync(held.Take(userId, agentId));

    private IReadOnlyList<PcRtcSession> OpenIn(Guid userId, Guid agentId) =>
        sessions.FindWhere(userId, s => s.AgentId == agentId && (s.Scopes & OfThePc) != PcRtcScopes.None);

    private async Task CloseAsync(IReadOnlyList<PcRtcSession> open, Func<PcRtcSession, bool> reopens, string what)
    {
        if (open.Count > 0)
        {
            await revoker.CloseSafelyAsync(
                [.. open.Select(s => (s, reopens(s) ? PcRtcCloseV1BodyReason.Rescoped : PcRtcCloseV1BodyReason.Revoked))], what);
        }
    }

    private async Task ReleaseAsync(IReadOnlyList<(string Slug, OutboundMessage Release)> releases)
    {
        if (releases.Count == 0)
        {
            return;
        }

        using var timeout = new CancellationTokenSource(PcRtcAccessListener.Timeout);
        try
        {
            foreach (var (slug, release) in releases)
            {
                await gateway.SendAsync(slug, release, timeout.Token);
            }
        }
        catch (OperationCanceledException)
        {
            // Not delivered in time: the agent releases by itself what stays held.
        }
    }
}

/// <summary>The account was paused, or lost the PC module: what it held in a shared PC is released right away.</summary>
internal sealed class PcMemberAccessListener(PcMemberAccessEnder ender) : IUserAccessListener
{
    public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);

        var ended = change.Kind == UserAccessChangeKind.AccountDisabled
            || (change.Kind == UserAccessChangeKind.ModuleRemoved && change.Module == AccessPermissions.PcModule);
        return ended ? ender.EndForAccountAsync(change.UserId) : Task.CompletedTask;
    }
}
