using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>What changes the rows of a delivery from outside of it. Each runs in the transaction of the caller, if there is one.</summary>
internal static class PhoneAccessRows
{
    /// <summary>
    /// The PC has to drop what these rows gave it. The PC keeps one permission of a phone for each TV, so every row of that TV on that PC
    /// goes with them, whoever gave it.
    /// </summary>
    public static Task<int> QueueDropAsync(
        TvDbContext db, IQueryable<TvPhoneAccess> lost, DateTimeOffset now, CancellationToken cancellationToken) =>
        db.TvPhoneAccess
            .Where(a => a.DropAt == null && lost.Any(l => l.AgentSlug == a.AgentSlug && l.NearbyId == a.NearbyId))
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.DropAt, now), cancellationToken);

    /// <summary>The record of a phone became the TV of a PC: what was given with it is known by the one that stays.</summary>
    public static Task<int> MoveAsync(TvDbContext db, Guid fromId, Guid intoId, CancellationToken cancellationToken) =>
        db.TvPhoneAccess.Where(a => a.TvId == fromId).ExecuteUpdateAsync(set => set.SetProperty(a => a.TvId, intoId), cancellationToken);

    /// <summary>
    /// The former agent never connects again, and the vault of the PC may still have what it got: the new one drops it. Nothing is left
    /// with the old slug, so a repeated event changes nothing.
    /// </summary>
    public static async Task ReplaceAgentAsync(
        TvDbContext db, string oldSlug, string newSlug, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var moved = await db.TvPhoneAccess.Where(a => a.AgentSlug == oldSlug).ExecuteUpdateAsync(
            set => set.SetProperty(a => a.AgentSlug, newSlug).SetProperty(a => a.DropAt, a => a.DropAt ?? now), cancellationToken);
        if (moved > 0)
        {
            await QueueDropAsync(db, db.TvPhoneAccess.Where(a => a.AgentSlug == newSlug && a.DropAt != null), now, cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>Deliveries that nobody took in time: the PC ended them by itself and kept nothing, so there is nothing to drop either.</summary>
    public static Task<int> EraseAbandonedAsync(IQueryable<TvPhoneAccess> rows, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var limit = now - BeginPhoneAccessHandler.Abandoned;
        return rows.Where(a => !a.MayHold && a.BegunAt < limit).ExecuteDeleteAsync(cancellationToken);
    }
}

/// <summary>One sender of drops for each PC at a time, in this instance.</summary>
internal sealed class PhoneAccessGate
{
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _turns = new(StringComparer.Ordinal);

    public async Task<IDisposable> EnterAsync(string agentSlug, CancellationToken cancellationToken)
    {
        var turn = _turns.GetOrAdd(agentSlug, _ => new SemaphoreSlim(1, 1));
        await turn.WaitAsync(cancellationToken);
        return new Turn(turn);
    }

    private sealed class Turn(SemaphoreSlim turn) : IDisposable
    {
        public void Dispose() => turn.Release();
    }
}

/// <summary>
/// When a PC that did not confirm a drop, or a read that failed, is tried again. In memory: after a restart each PC says hello, and that
/// looks anyway.
/// </summary>
internal sealed class PhoneAccessRetries(TimeProvider time)
{
    /// <summary>After the last one, only the safety net of the timer is left.</summary>
    private static readonly TimeSpan[] _waits =
        [TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(5), TimeSpan.FromMinutes(15), TimeSpan.FromMinutes(60)];

    private readonly ConcurrentDictionary<string, (int Failures, DateTimeOffset Due)> _waiting = new(StringComparer.Ordinal);

    public WakeSignal Wake { get; } = new();

    public DateTimeOffset Next => _waiting.Values.Select(w => w.Due).DefaultIfEmpty(DateTimeOffset.MaxValue).Min();

    public bool IsWaiting(string key) => _waiting.ContainsKey(key);

    public void Done(string key) => _waiting.TryRemove(key, out _);

    public void Failed(string key)
    {
        var now = time.GetUtcNow();
        _waiting.AddOrUpdate(
            key, _ => (1, now + _waits[0]),
            (_, was) => (was.Failures + 1, was.Failures < _waits.Length ? now + _waits[was.Failures] : DateTimeOffset.MaxValue));
        Wake.Notify();
    }

    /// <summary>What is due now, each only once: the outcome of the try says when the next one is.</summary>
    public IReadOnlyList<string> TakeDue()
    {
        var now = time.GetUtcNow();
        return [.. _waiting.Where(w => w.Value.Due <= now && _waiting.TryUpdate(w.Key, w.Value with { Due = DateTimeOffset.MaxValue }, w.Value))
            .Select(w => w.Key)];
    }
}

/// <summary>
/// Sends the pending drops of a PC and erases the rows only after it confirms them (ADR 0062). While a row waits, no <c>begin</c> of that
/// TV goes to that PC. So a copy can only erase a newer permission if it leaves after the confirmation of another copy: the gate excludes
/// it in one instance. Between two, only the one with the connection of the PC sends, and it reads the row again just before.
/// </summary>
internal sealed partial class PhoneAccessDrops(
    TvDbContext db, ITvCommandSender sender, IAgentPresenceReader presence, PhoneAccessGate gate, PhoneAccessRetries retries,
    ITvCommandAudit audit, TimeProvider time, ILogger<PhoneAccessDrops> logger)
{
    /// <summary>A PC that is still at a <c>put</c> may take longer. The drop stays pending and goes again.</summary>
    public static readonly TimeSpan DropTimeout = TimeSpan.FromSeconds(15);

    public static bool Takes(AgentPresenceInfo? info) =>
        info is { Connected: true, HelloAt: not null, SessionId: not null }
        && info.Capabilities.Contains(TvCapabilities.AccessV1, StringComparer.Ordinal);

    /// <param name="agentSlug">The PC.</param>
    /// <param name="origin">Who asked for it, if anybody did: only the trail tells the difference.</param>
    /// <param name="cancellationToken">Ends the wait for the PC too: the drop stays pending, and another copy of it does no harm.</param>
    public async Task DeliverAsync(string agentSlug, TvCommandOrigin? origin, CancellationToken cancellationToken)
    {
        using var turn = await gate.EnterAsync(agentSlug, cancellationToken);
        // Counted before it is tried: whatever ends it before the PC confirms everything leaves the next try set.
        retries.Failed(agentSlug);
        var done = true;
        var ofThisPc = db.TvPhoneAccess.Where(a => a.AgentSlug == agentSlug);
        await PhoneAccessRows.EraseAbandonedAsync(ofThisPc, time.GetUtcNow(), cancellationToken);
        var pending = await ofThisPc.Where(a => a.DropAt != null).Select(a => a.NearbyId).Distinct().ToListAsync(cancellationToken);
        foreach (var nearbyId in pending)
        {
            var rows = ofThisPc.Where(a => a.NearbyId == nearbyId);
            if (!await rows.AnyAsync(a => a.DropAt != null, cancellationToken))
            {
                continue;
            }

            if (presence.Get(agentSlug) is not { } info || !Takes(info))
            {
                return;
            }

            // Only on this connection: on the next one the hello asks again.
            var message = TvMessages.AccessDrop(nearbyId) with { RequiredSessionId = info.SessionId };
            var outcome = await sender.RequestAsync(agentSlug, message, DropTimeout, cancellationToken);
            LogDrop(message.Type, agentSlug, outcome.Status);
            if (outcome.IsDelivered)
            {
                await ConfirmAsync(agentSlug, rows, origin, outcome);
            }
            else if (outcome.Status != TvSendStatus.CommandFailed)
            {
                return;
            }

            done &= outcome.IsDelivered;
        }

        if (done)
        {
            retries.Done(agentSlug);
        }
    }

    private async Task ConfirmAsync(string agentSlug, IQueryable<TvPhoneAccess> rows, TvCommandOrigin? origin, TvSendOutcome outcome)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        var given = await rows.Select(a => new { a.OwnerId, a.TvId }).Distinct().ToListAsync(CancellationToken.None);
        await rows.ExecuteDeleteAsync(CancellationToken.None);
        foreach (var one in given)
        {
            var client = origin?.UserId == one.OwnerId ? origin.Client : new ClientInfo(null, null);
            await audit.RecordAsync(
                CommandAuditEntry.Create(
                    one.OwnerId, agentSlug, TvCommandNames.AccessDrop, null, ok: true, errorCode: null,
                    (int)outcome.Latency.TotalMilliseconds, client, time.GetUtcNow(), one.TvId),
                CancellationToken.None);
        }

        await transaction.CommitAsync(CancellationToken.None);
    }

    [LoggerMessage(Level = LogLevel.Information, Message = "{Type} to the agent {AgentId}: {Outcome}.")]
    private partial void LogDrop(string type, string agentId, TvSendStatus outcome);
}
