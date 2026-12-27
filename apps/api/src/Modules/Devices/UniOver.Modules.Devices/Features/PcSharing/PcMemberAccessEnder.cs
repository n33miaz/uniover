using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// Ends at once what a member still has open in a shared PC after the access changed: the direct channel closes, what was held is
/// released, a shutdown left counting is cancelled and the list of PCs of the account is read again. Called after the change is in the database, so it never fails the change:
/// what does not reach the agent now is done again when it comes back, or ends by the life of the channel.
/// </summary>
internal sealed class PcMemberAccessEnder(
    PcTargetCache cache, PcRtcSessions sessions, PcRtcRevoker revoker, PcHeldInputs held, PcMemberUse use, IAgentGateway gateway,
    IAgentPresenceReader presence, PcMemberShutdowns shutdowns, PcAgentResolver resolver, IAccessGrants grants, ITvDirectChannels? tv = null)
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
            s => s.Scopes.HasFlag(PcRtcScopes.Pc) && KnowsRescoped(s),
            "scopes");
        await ReleaseAsync(held.Take(userId, agentId));
        if (withoutPower)
        {
            await shutdowns.CancelAsync(userId, agentId, ended: true);
        }
    }

    /// <summary>
    /// What a family gives to the account may have changed: only what it no longer reaches ends. A channel that would outlive the new end
    /// opens again for the time left.
    /// </summary>
    public async Task CheckAgainAsync(Guid userId)
    {
        cache.Forget(userId);
        var plan = new List<(PcRtcSession, PcRtcCloseV1BodyReason)>();
        foreach (var session in sessions.FindWhere(userId, _ => true))
        {
            // One still being opened may live as long as the longest.
            var lives = session.NegotiatedUntil ?? session.OpenedAt + PcRtcHandler.MaxLifetime;
            if (await ReasonToCloseAsync(session, lives) is not null)
            {
                var reason = await ReasonToCloseAsync(session, null) ?? PcRtcCloseV1BodyReason.Rescoped;
                plan.Add((session, KnowsRescoped(session) ? reason : PcRtcCloseV1BodyReason.Revoked));
            }
        }

        if (plan.Count > 0)
        {
            await revoker.CloseSafelyAsync(plan, "family");
        }

        foreach (var agentId in held.PcsOf(userId))
        {
            if (!await KeepsAsync(userId, agentId))
            {
                await ReleaseAsync(held.Take(userId, agentId));
            }
        }

        await shutdowns.CancelAsync(userId, null, ended: false);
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

    private async Task<PcRtcCloseV1BodyReason?> ReasonToCloseAsync(PcRtcSession session, DateTimeOffset? lives) =>
        PcRtcReconciler.CloseReasonFor(session.Scopes, await PcRtcRights.StillValidAsync(
            resolver, grants, tv, session.UserId, session.Scopes, session.TvId, session.AgentSlug, CancellationToken.None, lives));

    private async Task<bool> KeepsAsync(Guid userId, Guid agentId) =>
        await grants.HasAsync(userId, AccessPermissions.PcModule, CancellationToken.None)
        && await resolver.ReachAsync(userId, agentId, CancellationToken.None) is { } pc
        && pc.Shared?.HasFlag(PcMemberScopes.Control) != false;

    /// <summary>An agent from before the reason does not know it and would refuse the whole message.</summary>
    private bool KnowsRescoped(PcRtcSession session) =>
        presence.Get(session.AgentSlug)?.Capabilities.Contains(PcMessages.TvRtcCapability, StringComparer.Ordinal) == true;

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

/// <summary>
/// The account was paused, or lost the PC module: what it held in a shared PC is released right away. When what it receives from a family
/// changed, what it has open is checked again.
/// </summary>
internal sealed class PcMemberAccessListener(PcMemberAccessEnder ender) : IUserAccessListener
{
    public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);

        if (change.Kind == UserAccessChangeKind.ThingsChanged)
        {
            return ender.CheckAgainAsync(change.UserId);
        }

        var ended = change.Kind == UserAccessChangeKind.AccountDisabled
            || (change.Kind == UserAccessChangeKind.ModuleRemoved && change.Module == AccessPermissions.PcModule);
        return ended ? ender.EndForAccountAsync(change.UserId) : Task.CompletedTask;
    }
}
