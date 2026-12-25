using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// The shutdown (or restart) a member left counting in a shared PC, up to a day ahead: it is cancelled when the account can no longer turn
/// that PC off. It is written with the membership before the command leaves, because the memory of the API does not survive a restart and
/// the PC only accepts the cancellation from the device that asked. What the PC does not confirm stays written, and is asked again when
/// the PC says that the shutdown is still waiting there.
/// </summary>
internal sealed partial class PcMemberShutdowns(
    DevicesDbContext db, IAgentGateway gateway, IAgentPresenceReader presence, PcPowerCountdowns countdowns, IAccessGrants grants,
    PairingAuditWriter audit, TimeProvider time, ILogger<PcMemberShutdowns> logger)
{
    /// <summary>Writes the countdown about to be sent. Its id is the one of the command.</summary>
    public Task RememberAsync(
        Guid userId, Guid agentId, Guid countdownId, PcOrigin origin, TimeSpan? delay, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(origin);

        var due = time.GetUtcNow() + (delay ?? TimeSpan.Zero);
        return db.PcMembers.Where(m => m.AgentId == agentId && m.UserId == userId).ExecuteUpdateAsync(
            set => set.SetProperty(m => m.ShutdownId, countdownId).SetProperty(m => m.ShutdownDue, due)
                .SetProperty(m => m.ShutdownDeviceId, origin.DeviceId).SetProperty(m => m.ShutdownDeviceName, origin.DeviceName),
            cancellationToken);
    }

    /// <summary>Cancels what these members left counting. Never fails who changed the access.</summary>
    /// <param name="ended">The account cannot turn the PC off for sure; without it, whoever still can is left alone.</param>
    public async Task CancelAsync(Guid? userId, Guid? agentId, bool ended)
    {
        try
        {
            foreach (var pending in await PendingAsync(m => (userId == null || m.UserId == userId) && (agentId == null || m.AgentId == agentId)))
            {
                if ((ended || !await MayTurnOffAsync(pending)) && MessageFor(pending) is { } message)
                {
                    var reply = await gateway.RequestAsync(pending.Slug, message, PcControlHandler.CommandTimeout, CancellationToken.None);

                    // A countdown that is already gone is as good as cancelled, but nobody cancelled it now.
                    if (reply.IsSuccess && (reply.Value.Ok || reply.Value.Error?.Code == PcProblems.CountdownGoneCode))
                    {
                        await ForgetAsync(pending, cancelled: reply.Value.Ok);
                    }
                }
            }
        }
#pragma warning disable CA1031 // The change of access is already saved; the cancellation is asked again when the PC reports the shutdown.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogNotCancelled(ex.GetType().Name);
        }
    }

    /// <summary>
    /// The PC says that this shutdown is waiting there, or no longer is. Called from the reading of its messages, so the answer to the
    /// cancellation is not awaited here: the confirmation is the PC saying that it no longer waits.
    /// </summary>
    public async Task ReportedAsync(string agentSlug, Guid countdownId, bool waiting, CancellationToken cancellationToken)
    {
        foreach (var pending in await PendingAsync(m => m.ShutdownId == countdownId))
        {
            if (pending.Slug != agentSlug || await MayTurnOffAsync(pending))
            {
                continue;
            }

            if (!waiting)
            {
                await ForgetAsync(pending, cancelled: time.GetUtcNow() < pending.Due);
            }
            else if (MessageFor(pending) is { } message)
            {
                await gateway.SendAsync(agentSlug, message, cancellationToken);
            }
        }
    }

    private async Task<bool> MayTurnOffAsync(Pending pending) =>
        pending.MayTurnOff && await grants.HasAsync(pending.UserId, AccessPermissions.PcModule, CancellationToken.None);

    /// <summary>Null for an agent that cancels blindly, unless this is the countdown known to be running there.</summary>
    private OutboundMessage? MessageFor(Pending pending)
    {
        var cancel = PcMessages.Power(PcPowerV1BodyAction.CancelShutdown) with { DeviceId = pending.DeviceId, DeviceName = pending.DeviceName };
        return presence.Get(pending.Slug)?.Capabilities.Contains(PcMessages.PowerCancelCapability, StringComparer.Ordinal) == true
            ? PcMessages.WithCountdown(cancel, pending.CountdownId)
            : countdowns.IsLive(pending.Slug, pending.CountdownId) ? cancel : null;
    }

    private async Task ForgetAsync(Pending pending, bool cancelled)
    {
        countdowns.Cancelled(pending.Slug, pending.CountdownId);
        var forgotten = await db.PcMembers.IgnoreQueryFilters()
            .Where(m => m.AgentId == pending.AgentId && m.UserId == pending.UserId && m.ShutdownId == pending.CountdownId)
            .ExecuteUpdateAsync(set => set.SetProperty(m => m.ShutdownId, (Guid?)null), CancellationToken.None);
        if (forgotten == 1 && cancelled)
        {
            // Nobody asked for it: the line has no author, only whose shutdown it was.
            audit.Add(PairingEvents.PcShutdownCancelled, new ClientInfo(null, null), agentId: pending.AgentId, subjectUserId: pending.UserId);
            await db.SaveChangesAsync(CancellationToken.None);
        }
    }

    private async Task<List<Pending>> PendingAsync(System.Linq.Expressions.Expression<Func<PcMember, bool>> which)
    {
        var floor = time.GetUtcNow() - PcPowerCountdowns.Lifetime;
        return await db.PcMembers.IgnoreQueryFilters().AsNoTracking()
            .Where(which)
            .Where(m => m.ShutdownId != null && m.ShutdownDue > floor)
            .Join(db.Agents, m => m.AgentId, a => a.Id, (m, a) => new Pending(
                m.AgentId, a.Slug, m.UserId, m.ShutdownId!.Value, m.ShutdownDue!.Value, m.ShutdownDeviceId, m.ShutdownDeviceName,
                m.RemovedAt == null && a.RevokedAt == null && (m.Scopes & PcMemberScopes.Power) != 0))
            .ToListAsync(CancellationToken.None);
    }

    private sealed record Pending(
        Guid AgentId, string Slug, Guid UserId, Guid CountdownId, DateTimeOffset Due, string? DeviceId, string? DeviceName, bool MayTurnOff);

    [LoggerMessage(Level = LogLevel.Warning, Message = "O desligamento deixado por quem perdeu o acesso ao PC não foi cancelado agora ({Error}).")]
    private partial void LogNotCancelled(string error);
}
