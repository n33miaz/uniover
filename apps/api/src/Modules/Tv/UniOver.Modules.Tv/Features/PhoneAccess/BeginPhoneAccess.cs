using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>The PC that gets the permission the phone has on this TV.</summary>
internal sealed record BeginPhoneAccessRequest(string? AgentSlug);

/// <summary>
/// <c>Status</c>: <c>ok</c> (the PC shows its code), <c>already_allowed</c>, <c>busy</c>, <c>no_screen</c>, <c>tv_not_selected</c> (the PC
/// drives another TV), <c>drop_pending</c> (the PC still has to drop the former one), <c>offline</c>, <c>unsupported</c> or <c>failed</c>.
/// The other fields come only with <c>ok</c>: what the app needs to compute the code by itself and to seal the permission.
/// </summary>
internal sealed record BeginPhoneAccessResponse(
    string Status, string? AgentId = null, string? TvId = null, Guid? TransferId = null, string? PublicKey = null);

/// <summary>
/// Opens the delivery of the permission of the phone to one PC (ADR 0062). Who may ask, and for which PC, is settled by the caller. The
/// API carries the public key of the PC and never computes, receives or returns a code.
/// </summary>
internal sealed class BeginPhoneAccessHandler(
    TvDbContext db, NearbyTvsHandler nearby, ITvCommandSender sender, TvAccessOffers offers, IAgentPresenceReader presence,
    ITvCommandAudit audit, PhoneAccessWorker worker, TimeProvider time)
{
    public static readonly TimeSpan BeginTimeout = TimeSpan.FromSeconds(30);

    /// <summary>The offer leaves before the result of the command; this only covers a changed order.</summary>
    public static readonly TimeSpan OfferGrace = TimeSpan.FromSeconds(2);

    /// <summary>The PC ends a delivery after 5 minutes. One that nobody took by then left nothing there.</summary>
    public static readonly TimeSpan Abandoned = TimeSpan.FromMinutes(10);

    private const string Family = "samsung";

    private static readonly string[] _reasons = ["already_allowed", "busy", "no_screen", PhoneAccess.NotSelected];

    /// <summary>Null when the TV is no longer one of its own.</summary>
    public async Task<BeginPhoneAccessResponse?> BeginAsync(
        TvCommandOrigin origin, Guid tvId, string agentSlug, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == tvId && t.Family == Family && t.DeviceHash != null, cancellationToken))
        {
            return new(PhoneAccess.Unsupported);
        }

        // Read before the search: if the PC reconnects meanwhile, what it said about its TV may no longer hold and nothing is sent.
        if (presence.Get(agentSlug) is not { Connected: true, SessionId: { } session } info)
        {
            return new(PhoneAccess.Offline);
        }

        if (!info.Capabilities.Contains(TvCapabilities.AccessV2, StringComparer.Ordinal))
        {
            return new(PhoneAccess.Unsupported);
        }

        var search = await nearby.SearchAsync(origin, agentSlug, cancellationToken);
        if (search.Status != PhoneAccess.Ok)
        {
            return new(search.Status);
        }

        if (search.Items.FirstOrDefault(tv => tv.Controlled && tv.Kind == Family) is not { } driven)
        {
            return new(PhoneAccess.NotSelected);
        }

        var delivery = TvPhoneAccess.Begin(tvId, origin.UserId, agentSlug, driven.Id, session, time.GetUtcNow());
        var (refused, name) = await StoreAsync(delivery, cancellationToken);
        if (name is null)
        {
            return refused is null ? null : new(refused);
        }

        return await OfferAsync(origin, delivery, name, cancellationToken);
    }

    /// <summary>Stored before it is sent. The name of the TV comes back when it was; otherwise the reason, or nothing if the TV is gone.</summary>
    private async Task<(string? Refused, string? Name)> StoreAsync(TvPhoneAccess delivery, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvRowLock.LockAsync(db, delivery.TvId, cancellationToken);
        var name = await db.Tvs.Where(t => t.Id == delivery.TvId).Select(t => t.Name).SingleOrDefaultAsync(cancellationToken);
        if (name is null || await db.IsJoinedAsync(delivery.TvId, cancellationToken))
        {
            return (null, null);
        }

        var ofThisPc = db.TvPhoneAccess.Where(a => a.AgentSlug == delivery.AgentSlug);
        if (await ofThisPc.AnyAsync(a => a.TvId == delivery.TvId && a.NearbyId == delivery.NearbyId && a.DropAt != null, cancellationToken))
        {
            return (PhoneAccess.DropPending, null);
        }

        var limit = delivery.BegunAt - Abandoned;
        await ofThisPc.Where(a => !a.MayHold && a.DropAt == null && a.BegunAt < limit).ExecuteDeleteAsync(cancellationToken);
        db.TvPhoneAccess.Add(delivery);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        worker.Given(delivery.TvId, delivery.AgentSlug);
        return (null, name);
    }

    private async Task<BeginPhoneAccessResponse> OfferAsync(
        TvCommandOrigin origin, TvPhoneAccess delivery, string name, CancellationToken cancellationToken)
    {
        var transfer = delivery.DeliveryId;
        var message = TvMessages.AccessBegin(transfer, delivery.NearbyId, name) with { RequiredSessionId = delivery.SessionId };
        var (outcome, publicKey) = await offers.RequestAsync(
            delivery.AgentSlug, transfer, () => sender.RequestAsync(delivery.AgentSlug, message, BeginTimeout, cancellationToken),
            OfferGrace, cancellationToken);
        var status = publicKey is not null ? PhoneAccess.Ok
            : outcome.Status == TvSendStatus.AgentOffline ? PhoneAccess.Offline
            : PhoneAccess.ReasonOf(outcome, _reasons);
        await audit.RecordAsync(
            PhoneAccess.Entry(TvCommandNames.AccessBegin, origin, delivery, status, outcome, time.GetUtcNow()), cancellationToken);
        if (publicKey is null)
        {
            await db.TvPhoneAccess.Where(a => a.Id == delivery.Id && a.DropAt == null).ExecuteDeleteAsync(cancellationToken);
            return new(status);
        }

        return new(status, delivery.AgentSlug, delivery.NearbyId, transfer, publicKey);
    }
}
