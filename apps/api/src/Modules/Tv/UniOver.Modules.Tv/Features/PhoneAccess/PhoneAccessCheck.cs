using System.Collections.Concurrent;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Persistence;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>
/// A permission depends on who gave it: still an account, still the owner of the TV and still with the PC (ADR 0062). Nothing tells this
/// module that a sharing was ended by a link, and no contract gives its end date, so it is looked at.
/// </summary>
internal sealed class PhoneAccessReconciler(
    TvDbContext db, PhoneAccessPcs pcs, ITvOwnership ownership, IAccountRoleDirectory accounts, PhoneAccessWorker worker,
    TimeProvider time)
{
    /// <summary>Queues the drops of a PC, or of every one with null, and erases what was abandoned. True when a permission was lost.</summary>
    public async Task<bool> ReconcileAsync(string? agentSlug, CancellationToken cancellationToken)
    {
        var rows = agentSlug is null ? db.TvPhoneAccess : db.TvPhoneAccess.Where(a => a.AgentSlug == agentSlug);
        await PhoneAccessRows.EraseAbandonedAsync(rows, time.GetUtcNow(), cancellationToken);
        var given = await rows.Where(a => a.DropAt == null).Select(a => new { a.OwnerId, a.TvId, a.AgentSlug }).Distinct()
            .ToListAsync(cancellationToken);
        given.ForEach(g => worker.Given(g.TvId, g.AgentSlug));
        var anyLost = false;
        foreach (var person in given.GroupBy(g => g.OwnerId))
        {
            var removed = await accounts.IsRemovedAsync(person.Key, cancellationToken);
            var owned = await ownership.OwnedAmongAsync(person.Key, [.. person.Select(g => g.TvId)], cancellationToken);
            var reached = await pcs.ReachedAsync(person.Key, cancellationToken);
            foreach (var lost in person.Where(g => removed || !owned.Contains(g.TvId) || !reached.Contains(g.AgentSlug)))
            {
                anyLost = true;
                await PhoneAccessRows.QueueDropAsync(
                    db, db.TvPhoneAccess.Where(a => a.OwnerId == lost.OwnerId && a.TvId == lost.TvId && a.AgentSlug == lost.AgentSlug),
                    time.GetUtcNow(), cancellationToken);
            }
        }

        return anyLost;
    }
}

/// <summary>
/// Looks at the permissions and sends the pending drops: after each hello of a PC, on the events that may end one, behind a request that
/// already woke the database, when a try that failed is due and, as the safety net, every
/// <see cref="TvModuleOptions.PhoneAccessCheckMinutes"/>. The free database sleeps without a query, so nothing else reads it. The safety
/// net also rests while no connected PC takes these messages, because the next hello looks anyway, and while the table is known to be empty.
/// </summary>
internal sealed partial class PhoneAccessWorker(
    IServiceScopeFactory scopes, IAgentPresenceReader presence, PhoneAccessRetries retries, TimeProvider time,
    IOptions<TvModuleOptions> options, ILogger<PhoneAccessWorker> logger) : BackgroundService, IAgentPresenceListener, IUserAccessListener
{
    /// <summary>The least time between two looks at one PC that requests start.</summary>
    public static readonly TimeSpan RequestRest = TimeSpan.FromMinutes(5);

    /// <summary>In <see cref="PhoneAccessRetries"/>, the read of every PC. No slug is empty.</summary>
    private const string Everything = "";

    private readonly ConcurrentDictionary<string, DateTimeOffset> _looked = new(StringComparer.Ordinal);

    // Which PC a TV gave a permission to: the TV of a phone names no PC. One that is no longer so only costs a look.
    private readonly ConcurrentDictionary<(Guid TvId, string AgentSlug), bool> _given = new();
    private volatile bool _mayHaveRows = true;
    private volatile bool _asked;
    private CancellationToken _stopping;

    /// <summary>A delivery was stored: the timer has something to look at.</summary>
    public void Watch() => _mayHaveRows = true;

    /// <summary>This TV gave its permission to this PC.</summary>
    public void Given(Guid tvId, string agentSlug)
    {
        _given[(tvId, agentSlug)] = true;
        Watch();
    }

    /// <summary>A drop was queued, or something may have been lost: it goes now if the PC is here.</summary>
    public void Notify()
    {
        Watch();
        _asked = true;
        retries.Wake.Notify();
    }

    /// <summary>A request just read this TV, so the database is awake: its PCs are looked at behind it, which never waits.</summary>
    public void Seen(Guid tvId, string? agentSlug)
    {
        var now = time.GetUtcNow();
        foreach (var pc in presence.All().Where(PhoneAccessDrops.Takes).Select(info => info.AgentId)
            .Where(pc => _mayHaveRows && (pc == agentSlug || _given.ContainsKey((tvId, pc)))))
        {
            var last = _looked.GetOrAdd(pc, DateTimeOffset.MinValue);
            if (now - last >= RequestRest && _looked.TryUpdate(pc, now, last))
            {
                _ = Task.Run(() => LookAtAsync(pc, onRequest: true));
            }
        }
    }

    /// <summary>Inside the connection of the agent: only starts the work.</summary>
    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        if (PhoneAccessDrops.Takes(info))
        {
            Watch();
            retries.Done(info.AgentId);
            _ = Task.Run(() => LookAtAsync(info.AgentId));
        }
    }

    /// <summary>An account was removed, or what it receives from a family or its use of the PCs changed: it may have lost a PC.</summary>
    public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        if (change is { Kind: UserAccessChangeKind.AccountDisabled or UserAccessChangeKind.ThingsChanged }
            or { Kind: UserAccessChangeKind.ModuleRemoved, Module: AccessPermissions.PcModule })
        {
            Notify();
        }

        return Task.CompletedTask;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _stopping = stoppingToken;
        var safetyNet = time.GetUtcNow() + options.Value.PhoneAccessCheck;
        try
        {
            while (true)
            {
                var next = retries.Next < safetyNet ? retries.Next : safetyNet;
                await retries.Wake.WaitAsync(next - time.GetUtcNow(), time, stoppingToken);
                var due = retries.TakeDue();
                if (Interlocked.Exchange(ref _asked, false) || due.Contains(Everything) || time.GetUtcNow() >= safetyNet)
                {
                    safetyNet = time.GetUtcNow() + options.Value.PhoneAccessCheck;
                    if (_mayHaveRows && presence.All().Any(PhoneAccessDrops.Takes))
                    {
                        await TryAsync(Everything, provider => LookAtAllAsync(provider, stoppingToken));
                    }
                }
                else
                {
                    // Not waited for: a PC that does not answer holds back no event.
                    _ = Task.WhenAll(due.Where(pc => PhoneAccessDrops.Takes(presence.Get(pc))).Select(pc => LookAtAsync(pc)));
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
        }
    }

    private async Task LookAtAllAsync(IServiceProvider provider, CancellationToken cancellationToken)
    {
        await provider.GetRequiredService<PhoneAccessReconciler>().ReconcileAsync(agentSlug: null, cancellationToken);
        var db = provider.GetRequiredService<TvDbContext>();
        // Before the read: a delivery stored meanwhile is not forgotten.
        _mayHaveRows = false;
        var left = await db.TvPhoneAccess.GroupBy(a => a.AgentSlug).Select(g => new { Slug = g.Key, Pending = g.Any(a => a.DropAt != null) })
            .ToListAsync(cancellationToken);
        if (left.Count > 0)
        {
            Watch();
        }

        retries.Done(Everything);
        // Each on its own, so that a PC that does not answer delays no other.
        await Task.WhenAll(left.Where(pc => pc.Pending && PhoneAccessDrops.Takes(presence.Get(pc.Slug))).Select(pc => DeliverAsync(pc.Slug)));
    }

    /// <param name="agentSlug">The PC.</param>
    /// <param name="onRequest">Behind a request: a drop that the PC did not take keeps its wait, unless there is a new one.</param>
    private async Task LookAtAsync(string agentSlug, bool onRequest = false)
    {
        _looked[agentSlug] = time.GetUtcNow();
        var lost = false;
        if (await TryAsync(agentSlug, async provider =>
                lost = await provider.GetRequiredService<PhoneAccessReconciler>().ReconcileAsync(agentSlug, _stopping))
            && (!onRequest || lost || !retries.IsWaiting(agentSlug)))
        {
            await DeliverAsync(agentSlug);
        }
    }

    /// <summary>A failure here is already counted by who sends.</summary>
    private Task<bool> DeliverAsync(string agentSlug) =>
        TryAsync(key: null, provider => provider.GetRequiredService<PhoneAccessDrops>().DeliverAsync(agentSlug, origin: null, _stopping));

    private async Task<bool> TryAsync(string? key, Func<IServiceProvider, Task> work)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            await work(scope.ServiceProvider);
            return true;
        }
        catch (OperationCanceledException)
        {
        }
#pragma warning disable CA1031 // Nobody waits for it: what is pending stays stored, and it is tried again.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogFailed(ex.GetType().Name);
        }

        if (key is not null)
        {
            Watch();
            retries.Failed(key);
        }

        return false;
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "The permissions of the phones on the PCs could not be looked at ({ErrorType}).")]
    private partial void LogFailed(string errorType);
}
