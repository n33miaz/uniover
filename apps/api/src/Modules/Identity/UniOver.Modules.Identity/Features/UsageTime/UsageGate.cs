using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.UsageTime;

/// <summary>
/// Says whether the limits let a person use a module now. <see cref="AccessGrantsService"/> asks it wherever a permission is checked,
/// only for who has limits, so no module has a rule of its own. The answer is kept for a few seconds (never past the instant it
/// changes), because the TV asks at every key.
/// <para>
/// A closed module ends what is open the same way a lost permission does: <see cref="IUserAccessListener"/> hears
/// <see cref="UserAccessChangeKind.ModuleRemoved"/>, out of the request, by <see cref="UsageLimitWorker"/>. The people who are using a
/// limited module are followed in memory until it closes; with nobody using one, the database is not touched.
/// </para>
/// A failure to count lets the person in and is logged: a limit is a rule of the house, not a lock.
/// </summary>
internal sealed partial class UsageGate(
    IServiceScopeFactory scopes, TimeProvider time, IOptions<IdentityModuleOptions> options, ILogger<UsageGate> logger) : IDisposable
{
    private const int PruneAbove = 512;

    /// <summary>How long the worker sleeps at most: a module closes no later than this after its time.</summary>
    internal static readonly TimeSpan MaxSleep = TimeSpan.FromMinutes(1);

    private static readonly UsageVerdict Unlimited = new(null, null, null, null, null);

    private readonly ConcurrentDictionary<(Guid UserId, string Module), Entry> _cache = new();
    private readonly ConcurrentDictionary<(Guid UserId, string Module), Followed> _followed = new();
    private readonly ConcurrentDictionary<(Guid UserId, string Module), Closing> _closed = new();
    private readonly ConcurrentQueue<(Guid UserId, string Module)> _toEnd = new();

    // Closings are rare (one for each day, person and module), so one gate for all of them is enough.
    private readonly SemaphoreSlim _closing = new(1, 1);

    // As in AccessGrantsService: a read that began before a change does not store what it saw.
    private long _epoch;

    private sealed record Entry(UsageVerdict Verdict, DateTimeOffset Expires);

    private sealed record Followed(DateTimeOffset At, DateTimeOffset? HoursEndAt, DateTimeOffset SeenAt);

    /// <summary>A closing the gate already knows: one for each local day and reason.</summary>
    /// <param name="Recorded">Whether the trail has it. Until then what is open was already told to end, but the line is still owed.</param>
    private sealed record Closing(DateOnly? Day, string? Reason, DateTimeOffset? OpensAt, bool Recorded);

    public WakeSignal Wake { get; } = new();

    public void Dispose() => _closing.Dispose();

    public async Task<UsageVerdict> CheckAsync(Guid userId, string module, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var key = (userId, module);
        if (_cache.TryGetValue(key, out var cached) && cached.Expires > now)
        {
            if (_followed.TryGetValue(key, out var followed))
            {
                _followed.TryUpdate(key, followed with { SeenAt = now }, followed);
            }

            return cached.Verdict;
        }

        return await EvaluateAsync(key, now, seen: true, cancellationToken);
    }

    /// <summary>Forgets what is known of the account: the next question reads the database. Call it after the commit of a change of limits.</summary>
    public void Invalidate(Guid userId)
    {
        Interlocked.Increment(ref _epoch);
        foreach (var module in UsageRules.Modules)
        {
            _cache.TryRemove((userId, module), out _);
        }
    }

    /// <summary>
    /// A change of limits may close a module at once for someone who is using it, and may close it sooner than was known: who is followed
    /// is asked again in the next round.
    /// </summary>
    public void Recheck(Guid userId)
    {
        Invalidate(userId);
        var now = time.GetUtcNow();
        foreach (var module in UsageRules.Modules)
        {
            // Followed even if nobody was: a channel may be open since before the account had a limit.
            _followed[(userId, module)] = new Followed(now, null, now);
        }

        Wake.Notify();
    }

    private async Task<UsageVerdict> EvaluateAsync((Guid UserId, string Module) key, DateTimeOffset now, bool seen, CancellationToken cancellationToken)
    {
        var epoch = Interlocked.Read(ref _epoch);
        UsageVerdict? verdict = null;
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var reader = scope.ServiceProvider.GetRequiredService<UsageTimeReader>();
            verdict = await reader.VerdictAsync(key.UserId, key.Module, now, cancellationToken) ?? Unlimited;
            if (verdict.IsOpen)
            {
                _closed.TryRemove(key, out _);
                Follow(key, verdict, now, seen);
            }
            else
            {
                await CloseAsync(scope.ServiceProvider.GetRequiredService<IdentityDbContext>(), key, verdict, now, cancellationToken);
            }
        }
#pragma warning disable CA1031 // A failure of the count must not lock anyone out: the permission itself was already checked.
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
#pragma warning restore CA1031
        {
            LogCountFailed(logger, ex.GetType().Name);
        }

        // Nothing was read: the person gets in, but the next question reads again. A verdict that only failed to be recorded is kept.
        if (verdict is null)
        {
            return Unlimited;
        }

        if (Interlocked.Read(ref _epoch) == epoch)
        {
            Store(key, verdict, now);
        }

        return verdict;
    }

    private void Follow((Guid UserId, string Module) key, UsageVerdict verdict, DateTimeOffset now, bool seen)
    {
        // Nothing closes it today, but the next day has its own rule: what is still open then is asked again when it starts.
        if ((verdict.ClosesAt ?? verdict.DayEndsAt) is not { } closes)
        {
            _followed.TryRemove(key, out _);
            return;
        }

        var seenAt = seen || !_followed.TryGetValue(key, out var before) ? now : before.SeenAt;

        // Who stopped asking spends no more minutes: only the end of the hours is still waited for.
        var at = now - seenAt >= TimeSpan.FromMinutes(options.Value.Usage.FollowMinutes) ? verdict.HoursEndAt : closes;
        if (at is not { } due)
        {
            _followed.TryRemove(key, out _);
            return;
        }

        _followed[key] = new Followed(due, verdict.HoursEndAt, seenAt);
        if (due - now < MaxSleep)
        {
            Wake.Notify();
        }
    }

    /// <summary>
    /// The first time a module closes for the person: the trail gets it once for the day and the reason, and what is open ends. One
    /// question at a time gets past the first check: reading the trail and writing to it is one step inside the instance. The closing is
    /// known only after the line is saved; until then the person is followed, so the worker tries again even if nobody asks.
    /// </summary>
    private async Task CloseAsync(
        IdentityDbContext db, (Guid UserId, string Module) key, UsageVerdict verdict, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var recorded = new Closing(verdict.Day, verdict.Reason, verdict.OpensAt, Recorded: true);
        if (IsKnown(key, recorded))
        {
            _followed.TryRemove(key, out _);
            return;
        }

        _followed[key] = new Followed(now + MaxSleep, null, now);
        await _closing.WaitAsync(cancellationToken);
        try
        {
            if (!IsKnown(key, recorded))
            {
                var owed = recorded with { Recorded = false };
                if (!IsKnown(key, owed))
                {
                    _closed[key] = owed;
                    _toEnd.Enqueue(key);
                    Wake.Notify();
                }

                await RecordClosedAsync(db, key, verdict, now, cancellationToken);
                _closed[key] = recorded;
            }

            _followed.TryRemove(key, out _);
        }
        finally
        {
            _closing.Release();
        }
    }

    private bool IsKnown((Guid UserId, string Module) key, Closing closing) =>
        _closed.TryGetValue(key, out var known) && known == closing;

    private async Task RecordClosedAsync(
        IdentityDbContext db, (Guid UserId, string Module) key, UsageVerdict verdict, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var detail = $"{key.Module}|{verdict.Reason}";
        var zone = options.Value.Usage.ZoneOf(
            await db.Users.Where(u => u.Id == key.UserId).Select(u => u.TimeZone).SingleOrDefaultAsync(cancellationToken));
        var today = UsageClock.At(UsageClock.DayOf(now, zone), 0, zone);
        if (!await db.LoginAudit.AnyAsync(
            a => a.UserId == key.UserId && a.Event == AuditEvents.UsageTimeClosed && a.Detail == detail && a.OccurredAt >= today, cancellationToken))
        {
            db.LoginAudit.Add(LoginAuditEntry.Create(key.UserId, AuditEvents.UsageTimeClosed, now, null, null, detail));
            await db.SaveChangesAsync(cancellationToken);
        }
    }

    /// <summary>One round of the worker: asks again for who reached the end of their time and ends what is open in the modules that closed.</summary>
    public async Task RunDueAsync(CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        foreach (var (key, followed) in _followed)
        {
            if (followed.At <= now)
            {
                _cache.TryRemove(key, out _);
                await EvaluateAsync(key, now, seen: false, cancellationToken);
            }
        }

        while (_toEnd.TryDequeue(out var key))
        {
            await using var scope = scopes.CreateAsyncScope();
            if (await ReopenedAsync(scope.ServiceProvider.GetRequiredService<UsageTimeReader>(), key, now, cancellationToken))
            {
                continue;
            }

            await scope.ServiceProvider.GetRequiredService<UserAccessNotifier>()
                .NotifyAsync(new UserAccessChange(key.UserId, UserAccessChangeKind.ModuleRemoved, Module: key.Module));
        }
    }

    /// <summary>
    /// Whether the module opened again after its closing was put in the queue: the notice does not say which channel it is about, so it
    /// would end one that was opened since. What is open goes on being followed. A failed reading keeps the notice.
    /// </summary>
    private async Task<bool> ReopenedAsync(
        UsageTimeReader reader, (Guid UserId, string Module) key, DateTimeOffset now, CancellationToken cancellationToken)
    {
        try
        {
            var verdict = await reader.VerdictAsync(key.UserId, key.Module, now, cancellationToken) ?? Unlimited;
            if (!verdict.IsOpen)
            {
                return false;
            }

            _cache.TryRemove(key, out _);
            _closed.TryRemove(key, out _);
            Follow(key, verdict, now, seen: false);
            return true;
        }
#pragma warning disable CA1031 // The module did close: without a new answer, that is the one that counts.
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
#pragma warning restore CA1031
        {
            LogReadAgainFailed(logger, ex.GetType().Name);
            return false;
        }
    }

    /// <summary>How long until someone who is followed reaches the end of their time, at most <see cref="MaxSleep"/>.</summary>
    public TimeSpan UntilNext()
    {
        var now = time.GetUtcNow();
        var wait = MaxSleep;
        foreach (var (_, followed) in _followed)
        {
            wait = followed.At - now < wait ? followed.At - now : wait;
        }

        // At least one second: an entry that cannot be read (the database is out) is not asked again without a pause.
        return wait > TimeSpan.FromSeconds(1) ? wait : TimeSpan.FromSeconds(1);
    }

    private void Store((Guid UserId, string Module) key, UsageVerdict verdict, DateTimeOffset now)
    {
        if (_cache.Count > PruneAbove)
        {
            foreach (var (old, entry) in _cache)
            {
                if (entry.Expires <= now)
                {
                    _cache.TryRemove(old, out _);
                    _closed.TryRemove(old, out _);
                }
            }
        }

        var expires = now + options.Value.Usage.CacheLifetime;
        var change = verdict.ClosesAt ?? verdict.OpensAt;
        _cache[key] = new Entry(verdict, change < expires ? change.Value : expires);
    }

    // Only the type: the message of a driver may have details of the connection. No account id in the log.
    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível contar o tempo de uso ({ErrorType}): acesso mantido.")]
    private static partial void LogCountFailed(ILogger logger, string errorType);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível reler o tempo de uso ({ErrorType}): encerramento mantido.")]
    private static partial void LogReadAgainFailed(ILogger logger, string errorType);
}

/// <summary>Runs <see cref="UsageGate.RunDueAsync"/> when someone reaches the end of their time. It sleeps in memory, not in the database.</summary>
internal sealed partial class UsageLimitWorker(UsageGate gate, TimeProvider time, ILogger<UsageLimitWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await gate.Wake.WaitAsync(gate.UntilNext(), time, stoppingToken);
                await gate.RunDueAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
#pragma warning disable CA1031 // One bad round must not stop the limits of everyone.
            catch (Exception ex)
#pragma warning restore CA1031
            {
                LogRoundFailed(logger, ex.GetType().Name);
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Falha ao encerrar o que passou do tempo de uso ({Error}).")]
    private static partial void LogRoundFailed(ILogger logger, string error);
}
