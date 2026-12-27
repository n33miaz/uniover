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
using UniOver.Modules.Identity.Contracts;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>
/// The shutdown (or restart) a member left counting in a shared PC, up to a day ahead: it is cancelled when the account can no longer turn
/// that PC off. It is written before the command leaves, because the memory of the API does not survive a restart and the PC only accepts
/// the cancellation from the device that asked. A request that fails leaves the one before it counting, and one without an answer may have
/// replaced it or not: each has its own line, and ending the access cancels them all. What the PC does not confirm stays written, and is
/// asked again when the PC says that the shutdown is still waiting there, even if the account got the access back meanwhile.
/// </summary>
internal sealed partial class PcMemberShutdowns(
    DevicesDbContext db, IAgentGateway gateway, IAgentPresenceReader presence, PcPowerCountdowns countdowns, IAccessGrants grants,
    PairingAuditWriter audit, TimeProvider time, PcFamily family, ILogger<PcMemberShutdowns> logger)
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
        var received = await PowerFromFamilyAsync(userId, agentId, due, cancellationToken);
        var holders = received.Select(r => r.HolderId).Distinct().ToArray();
        return await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO devices.pc_member_shutdowns (id, agent_id, user_id, asked_at, due, device_id, device_name, awaiting_reply)
            SELECT {countdownId}, a.id, {userId}, {now}, {due}, {origin.DeviceId}::text, {origin.DeviceName}::text, TRUE
            FROM devices.agents a
            WHERE a.id = {agentId} AND a.revoked_at IS NULL AND (a.paired_by = ANY({holders}) OR EXISTS (
                SELECT 1 FROM devices.pc_members m
                WHERE m.agent_id = a.id AND m.user_id = {userId} AND m.removed_at IS NULL AND (m.scopes & {(int)PcMemberScopes.Power}) <> 0))
            """,
            cancellationToken) == 1;
    }

    /// <summary>The PC answered the command of this countdown: from now on, not knowing it means that it no longer counts.</summary>
    public Task AnsweredAsync(Guid countdownId) =>
        db.PcMemberShutdowns
            .Where(s => s.Id == countdownId)
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.AwaitingReply, false), CancellationToken.None);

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
    /// <param name="ended">
    /// The account cannot turn the PC off for sure; without it, whoever still can is left alone, except for what was already to be cancelled.
    /// </param>
    public async Task CancelAsync(Guid? userId, Guid? agentId, bool ended)
    {
        try
        {
            var unwanted = new List<Pending>();
            foreach (var pending in await PendingAsync(s => (userId == null || s.UserId == userId) && (agentId == null || s.AgentId == agentId)))
            {
                if (ended || await IsUnwantedAsync(pending))
                {
                    unwanted.Add(pending);
                }
            }

            // Before anything is sent: the PC may be off, and the access may be back when it returns.
            await RequestCancelAsync(unwanted);
            var asked = new List<(Pending Pending, Task<Result<AgentReply>> Reply)>();
            foreach (var pending in unwanted)
            {
                if (MessageFor(pending) is { } message)
                {
                    // All at once: a PC that does not answer costs one wait, and not one for each countdown.
                    asked.Add((pending, gateway.RequestAsync(pending.Slug, message, PcControlHandler.CommandTimeout, CancellationToken.None)));
                }
            }

            await Task.WhenAll(asked.Select(a => a.Reply));
            foreach (var (pending, answer) in asked)
            {
                // A countdown that is already gone is as good as cancelled, but nobody cancelled it now. One still on its way is not gone: it
                // stays written, and who sent it cancels it when the PC answers.
                var reply = await answer;
                if (reply.IsSuccess && (reply.Value.Ok || (reply.Value.Error?.Code == PcProblems.CountdownGoneCode && !pending.OnItsWay)))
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
            if (pending.Slug != agentSlug || !await IsUnwantedAsync(pending))
            {
                continue;
            }

            if (!waiting)
            {
                await ForgetAsync(pending, cancelled: time.GetUtcNow() < pending.Due);
                continue;
            }

            await RequestCancelAsync([pending]);
            if (MessageFor(pending) is { } message)
            {
                await gateway.SendAsync(agentSlug, message, cancellationToken);
            }
        }
    }

    /// <summary>It was already to be cancelled, or the account can no longer turn the PC off at that hour.</summary>
    private async Task<bool> IsUnwantedAsync(Pending pending) =>
        pending.CancelRequested
        || pending.PcRemoved
        || !await grants.HasAsync(pending.UserId, AccessPermissions.PcModule, CancellationToken.None)
        || !((pending.ByLink && await grants.HasOwnAsync(pending.UserId, AccessPermissions.PcModule, CancellationToken.None))
            || (await PowerFromFamilyAsync(pending.UserId, pending.AgentId, pending.Due, CancellationToken.None))
                .Any(r => r.HolderId == pending.HolderId));

    /// <summary>What families give to the account that turns this PC off at that hour. Whose the PC is, the caller confirms.</summary>
    private async Task<IEnumerable<ReceivedAccess>> PowerFromFamilyAsync(
        Guid userId, Guid agentId, DateTimeOffset due, CancellationToken cancellationToken) =>
        (await family.ReceivedAsync(userId, cancellationToken)).Where(r => (r.ItemId is null || r.ItemId == agentId)
            && !(r.Until <= due) && PcMemberScopeNames.Known(r.Scopes).HasFlag(PcMemberScopes.Power));

    private async Task RequestCancelAsync(IReadOnlyList<Pending> unwanted)
    {
        var ids = unwanted.Where(p => !p.CancelRequested).Select(p => p.CountdownId).ToList();
        if (ids.Count > 0)
        {
            var now = time.GetUtcNow();
            await db.PcMemberShutdowns
                .Where(s => ids.Contains(s.Id) && s.CancelRequestedAt == null)
                .ExecuteUpdateAsync(set => set.SetProperty(s => s.CancelRequestedAt, now), CancellationToken.None);
        }
    }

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
        var now = time.GetUtcNow();
        var floor = now - PcPowerCountdowns.Lifetime;

        // Without an answer for longer than a command takes, it is no longer on its way.
        var sent = now - StillOnItsWay;
        return await db.PcMemberShutdowns.AsNoTracking()
            .Where(which)
            .Where(s => s.Due > floor)
            .OrderBy(s => s.AskedAt)
            .Join(db.Agents, s => s.AgentId, a => a.Id, (s, a) => new Pending(
                s.AgentId, a.Slug, a.PairedBy, s.UserId, s.Id, s.Due, s.DeviceId, s.DeviceName, a.RevokedAt != null,
                db.PcMembers.Any(m => m.AgentId == s.AgentId && m.UserId == s.UserId && (m.Scopes & PcMemberScopes.Power) != 0),
                s.CancelRequestedAt != null, s.AwaitingReply && s.AskedAt >= sent))
            .ToListAsync(CancellationToken.None);
    }

    private sealed record Pending(
        Guid AgentId, string Slug, Guid HolderId, Guid UserId, Guid CountdownId, DateTimeOffset Due, string? DeviceId, string? DeviceName,
        bool PcRemoved, bool ByLink, bool CancelRequested, bool OnItsWay);

    [LoggerMessage(Level = LogLevel.Warning, Message = "O desligamento deixado por quem perdeu o acesso ao PC não foi cancelado agora ({Error}).")]
    private partial void LogNotCancelled(string error);
}
