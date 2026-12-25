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
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// The shutdown (or restart) a member left counting in a shared PC, up to a day ahead: it is cancelled when the account can no longer turn
/// that PC off. It is written before the command leaves, because the memory of the API does not survive a restart and the PC only accepts
/// the cancellation from the device that asked. A request that fails leaves the one before it counting, and one without an answer may have
/// replaced it or not: each has its own line, and ending the access cancels them all. What the PC does not confirm stays written, and is
/// asked again when the PC says that the shutdown is still waiting there.
/// </summary>
internal sealed partial class PcMemberShutdowns(
    DevicesDbContext db, IAgentGateway gateway, IAgentPresenceReader presence, PcPowerCountdowns countdowns, IAccessGrants grants,
    PairingAuditWriter audit, TimeProvider time, ILogger<PcMemberShutdowns> logger)
{
    /// <summary>More than a command takes to end, counting the wait for a PC that is reconnecting.</summary>
    internal static readonly TimeSpan StillOnItsWay = TimeSpan.FromMinutes(1);

    /// <summary>
    /// Writes the countdown about to be sent. Its id is the one of the command. False when the account can no longer turn this PC off: with
    /// nothing written nobody could cancel it, so the command must not go.
    /// </summary>
    public async Task<bool> RememberAsync(
        Guid userId, Guid agentId, Guid countdownId, PcOrigin origin, TimeSpan? delay, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(origin);

        var now = time.GetUtcNow();
        var due = now + (delay ?? TimeSpan.Zero);
        return await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO devices.pc_member_shutdowns (id, agent_id, user_id, asked_at, due, device_id, device_name)
            SELECT {countdownId}, agent_id, user_id, {now}, {due}, {origin.DeviceId}::text, {origin.DeviceName}::text
            FROM devices.pc_members
            WHERE agent_id = {agentId} AND user_id = {userId} AND removed_at IS NULL AND (scopes & {(int)PcMemberScopes.Power}) <> 0
            """,
            cancellationToken) == 1;
    }

    /// <summary>The PC took this countdown, which replaces the ones it had before.</summary>
    public Task AcceptedAsync(Guid userId, Guid agentId, Guid countdownId)
    {
        // One asked for a moment ago may still be on its way and arrive after this one: it stays, and cancelling it does no harm.
        var before = time.GetUtcNow() - StillOnItsWay;
        return db.PcMemberShutdowns
            .Where(s => s.AgentId == agentId && s.UserId == userId && s.Id != countdownId && s.AskedAt < before)
            .ExecuteDeleteAsync(CancellationToken.None);
    }

    /// <summary>The PC refused this countdown before looking at it: it never ran, and the one before it goes on.</summary>
    public Task RefusedAsync(Guid countdownId) =>
        db.PcMemberShutdowns.Where(s => s.Id == countdownId).ExecuteDeleteAsync(CancellationToken.None);

    /// <summary>Cancels what these members left counting. Never fails who changed the access.</summary>
    /// <param name="ended">The account cannot turn the PC off for sure; without it, whoever still can is left alone.</param>
    public async Task CancelAsync(Guid? userId, Guid? agentId, bool ended)
    {
        try
        {
            var asked = new List<(Pending Pending, Task<Result<AgentReply>> Reply)>();
            foreach (var pending in await PendingAsync(s => (userId == null || s.UserId == userId) && (agentId == null || s.AgentId == agentId)))
            {
                if ((ended || !await MayTurnOffAsync(pending)) && MessageFor(pending) is { } message)
                {
                    // All at once: a PC that does not answer costs one wait, and not one for each countdown.
                    asked.Add((pending, gateway.RequestAsync(pending.Slug, message, PcControlHandler.CommandTimeout, CancellationToken.None)));
                }
            }

            await Task.WhenAll(asked.Select(a => a.Reply));
            foreach (var (pending, answer) in asked)
            {
                // A countdown that is already gone is as good as cancelled, but nobody cancelled it now.
                var reply = await answer;
                if (reply.IsSuccess && (reply.Value.Ok || reply.Value.Error?.Code == PcProblems.CountdownGoneCode))
                {
                    await ForgetAsync(pending, cancelled: reply.Value.Ok);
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
        foreach (var pending in await PendingAsync(s => s.Id == countdownId))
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
        var forgotten = await db.PcMemberShutdowns.Where(s => s.Id == pending.CountdownId).ExecuteDeleteAsync(CancellationToken.None);
        if (forgotten == 1 && cancelled)
        {
            // Nobody asked for it: the line has no author, only whose shutdown it was.
            audit.Add(PairingEvents.PcShutdownCancelled, new ClientInfo(null, null), agentId: pending.AgentId, subjectUserId: pending.UserId);
            await db.SaveChangesAsync(CancellationToken.None);
        }
    }

    private async Task<List<Pending>> PendingAsync(System.Linq.Expressions.Expression<Func<PcMemberShutdown, bool>> which)
    {
        var floor = time.GetUtcNow() - PcPowerCountdowns.Lifetime;
        return await db.PcMemberShutdowns.AsNoTracking()
            .Where(which)
            .Where(s => s.Due > floor)
            .OrderBy(s => s.AskedAt)
            .Join(db.PcMembers.IgnoreQueryFilters(), s => new { s.AgentId, s.UserId }, m => new { m.AgentId, m.UserId }, (s, m) => new { s, m })
            .Join(db.Agents, x => x.s.AgentId, a => a.Id, (x, a) => new Pending(
                x.s.AgentId, a.Slug, x.s.UserId, x.s.Id, x.s.Due, x.s.DeviceId, x.s.DeviceName,
                x.m.RemovedAt == null && a.RevokedAt == null && (x.m.Scopes & PcMemberScopes.Power) != 0))
            .ToListAsync(CancellationToken.None);
    }

    private sealed record Pending(
        Guid AgentId, string Slug, Guid UserId, Guid CountdownId, DateTimeOffset Due, string? DeviceId, string? DeviceName, bool MayTurnOff);

    [LoggerMessage(Level = LogLevel.Warning, Message = "O desligamento deixado por quem perdeu o acesso ao PC não foi cancelado agora ({Error}).")]
    private partial void LogNotCancelled(string error);
}
