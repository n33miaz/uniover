using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>The delivery of <c>begin</c> and the permission, sealed by the app for the public key that came with it.</summary>
internal sealed record PutPhoneAccessRequest(Guid? TransferId, string? Sealed);

/// <summary>
/// <c>Status</c>: <c>ok</c> (the TV accepted and the PC uses the permission), <c>busy</c>, <c>expired</c> (another <c>begin</c> is needed),
/// <c>sealed_invalid</c>, <c>tv_not_selected</c>, <c>tv_unreachable</c>, <c>tv_standby</c>, <c>phone_permission_refused</c>, <c>offline</c>
/// (nothing was sent), <c>failed</c> or <c>unknown</c> (it was sent and no answer came: it is never repeated, and the next <c>begin</c>
/// tells whether the PC has the permission).
/// </summary>
internal sealed record PutPhoneAccessResponse(string Status);

/// <summary>
/// Forwards the sealed permission to the PC, at most once and only on the connection on which the delivery began (ADR 0062). The sealed
/// text is not opened, stored or logged.
/// </summary>
internal sealed class PutPhoneAccessHandler(
    TvDbContext db, PhoneAccessPcs pcs, ITvCommandSender sender, IAgentPresenceReader presence, ITvCommandAudit audit, TimeProvider time)
{
    public static readonly TimeSpan PutTimeout = TimeSpan.FromSeconds(45);

    /// <summary>The PC answers these before the token goes to the TV, and keeps nothing.</summary>
    private static readonly string[] _nothingKept =
        ["busy", PhoneAccess.Expired, "sealed_invalid", PhoneAccess.NotSelected, "tv_unreachable", "tv_standby"];

    private static readonly string[] _reasons = [.. _nothingKept, "phone_permission_refused"];

    /// <summary>Null when the person no longer reaches the PC.</summary>
    public async Task<PutPhoneAccessResponse?> PutAsync(
        TvCommandOrigin origin, Guid tvId, Guid transferId, string sealedText, CancellationToken cancellationToken)
    {
        var delivery = await db.TvPhoneAccess.AsNoTracking().SingleOrDefaultAsync(
            a => a.TransferId == transferId && a.TvId == tvId && a.OwnerId == origin.UserId, cancellationToken);
        if (delivery is null)
        {
            return new(PhoneAccess.Expired);
        }

        if (!await pcs.ReachesAsync(origin.UserId, delivery.AgentSlug, cancellationToken))
        {
            return null;
        }

        if (!await TakeAsync(delivery, cancellationToken))
        {
            return new(PhoneAccess.Expired);
        }

        // From here on the app may go away: the PC answers anyway, and what it says has to be stored.
        if (presence.Get(delivery.AgentSlug) is not { Connected: true } info || info.SessionId != delivery.SessionId)
        {
            await ForgetAsync(delivery);
            return new(presence.Get(delivery.AgentSlug)?.Connected == true ? PhoneAccess.Expired : PhoneAccess.Offline);
        }

        var message = TvMessages.AccessPut(transferId, delivery.NearbyId, sealedText) with { RequiredSessionId = delivery.SessionId };
        var outcome = await sender.RequestAsync(delivery.AgentSlug, message, PutTimeout, CancellationToken.None);
        var status = StatusOf(outcome);
        if (status == PhoneAccess.Ok)
        {
            await ProveAsync(delivery);
        }
        else if ((status == PhoneAccess.Offline || _nothingKept.Contains(status))
            && !(Stalled(outcome) && await PutBackAsync(delivery)))
        {
            await ForgetAsync(delivery);
        }

        await audit.RecordAsync(
            PhoneAccess.Entry(TvCommandNames.AccessPut, origin, delivery, status, outcome, time.GetUtcNow()), CancellationToken.None);
        return new(status);
    }

    /// <summary>
    /// One statement, so that of two requests, also on two instances, only one goes on. Before anything leaves, the row already says that
    /// the PC may have the permission.
    /// </summary>
    private async Task<bool> TakeAsync(TvPhoneAccess delivery, CancellationToken cancellationToken) =>
        await db.TvPhoneAccess
            .Where(a => a.Id == delivery.Id && a.TransferId == delivery.TransferId
                && !db.TvPhoneAccess.Any(d =>
                    d.TvId == a.TvId && d.AgentSlug == delivery.AgentSlug && d.NearbyId == delivery.NearbyId && d.DropAt != null))
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.TransferId, (Guid?)null).SetProperty(a => a.MayHold, true), cancellationToken) == 1;

    /// <summary>
    /// Only after <c>ok</c>: the PC compared the id and the certificate that came sealed from the phone with the TV it drives. The former
    /// deliveries of this TV to this PC are over, whoever began them, because it keeps one permission of a phone for each TV. One that
    /// began later is not a former one: it replaced this.
    /// </summary>
    private async Task ProveAsync(TvPhoneAccess delivery)
    {
        var now = time.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        await db.TvPhoneAccess.Where(a => a.Id == delivery.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.ProvenAt, now), CancellationToken.None);
        await db.TvPhoneAccess
            .Where(a => a.Id != delivery.Id && a.AgentSlug == delivery.AgentSlug && a.NearbyId == delivery.NearbyId
                && a.BegunAt <= delivery.BegunAt && a.TransferId == null && a.DropAt == null)
            .ExecuteDeleteAsync(CancellationToken.None);
        await transaction.CommitAsync(CancellationToken.None);
    }

    /// <summary>The permission did not stay on the PC. A drop that was asked meanwhile still goes.</summary>
    private Task<int> ForgetAsync(TvPhoneAccess delivery) =>
        db.TvPhoneAccess.Where(a => a.Id == delivery.Id && a.DropAt == null).ExecuteDeleteAsync(CancellationToken.None);

    /// <summary>
    /// Opens again a delivery that did not leave. Not when another one began for this PC meanwhile, nor when there is something to drop
    /// or its time ended.
    /// </summary>
    /// <returns>False when it was not opened again.</returns>
    private async Task<bool> PutBackAsync(TvPhoneAccess delivery)
    {
        var limit = time.GetUtcNow() - BeginPhoneAccessHandler.Abandoned;
        return await db.TvPhoneAccess
            .Where(a => a.Id == delivery.Id && a.DropAt == null && a.BegunAt > limit
                && !db.TvPhoneAccess.Any(d => d.Id != a.Id && d.AgentSlug == a.AgentSlug && d.BegunAt >= a.BegunAt))
            .ExecuteUpdateAsync(
                set => set.SetProperty(a => a.TransferId, delivery.TransferId).SetProperty(a => a.MayHold, delivery.MayHold),
                CancellationToken.None) == 1;
    }

    /// <summary>Connected but silent: the gateway refused before it sent.</summary>
    private static bool Stalled(TvSendOutcome outcome) =>
        outcome.Status == TvSendStatus.AgentOffline && outcome.ErrorCode == AgentErrors.StalledCode;

    private static string StatusOf(TvSendOutcome outcome) => outcome.Status switch
    {
        TvSendStatus.Delivered => PhoneAccess.Ok,
        _ when Stalled(outcome) => PhoneAccess.Offline,
        // The connection may have fallen after the text left.
        TvSendStatus.AgentOffline or TvSendStatus.AgentTimeout => PhoneAccess.Unknown,
        _ => PhoneAccess.ReasonOf(outcome, _reasons),
    };
}
