using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Persistence;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>
/// A permission depends on who gave it: still an account, still the owner of the TV and still with the PC (ADR 0062). Nothing tells this
/// module that a sharing ended, and one with an end date ends with no event, so it is looked at.
/// </summary>
internal sealed class PhoneAccessReconciler(
    TvDbContext db, PhoneAccessPcs pcs, ITvOwnership ownership, IAccountRoleDirectory accounts, TimeProvider time)
{
    /// <summary>Queues the drops of a PC, or of every one with null, and erases what was abandoned.</summary>
    public async Task ReconcileAsync(string? agentSlug, CancellationToken cancellationToken)
    {
        var rows = agentSlug is null ? db.TvPhoneAccess : db.TvPhoneAccess.Where(a => a.AgentSlug == agentSlug);
        await PhoneAccessRows.EraseAbandonedAsync(rows, time.GetUtcNow(), cancellationToken);
        var given = await rows.Where(a => a.DropAt == null).Select(a => new { a.OwnerId, a.TvId, a.AgentSlug }).Distinct()
            .ToListAsync(cancellationToken);
        foreach (var person in given.GroupBy(g => g.OwnerId))
        {
            var removed = await accounts.IsRemovedAsync(person.Key, cancellationToken);
            var owned = await ownership.OwnedAmongAsync(person.Key, [.. person.Select(g => g.TvId)], cancellationToken);
            var reached = await pcs.ReachedAsync(person.Key, cancellationToken);
            foreach (var lost in person.Where(g => removed || !owned.Contains(g.TvId) || !reached.Contains(g.AgentSlug)))
            {
                await PhoneAccessRows.QueueDropAsync(
                    db, db.TvPhoneAccess.Where(a => a.OwnerId == lost.OwnerId && a.TvId == lost.TvId && a.AgentSlug == lost.AgentSlug),
                    time.GetUtcNow(), cancellationToken);
            }
        }
    }
}

/// <summary>
/// Looks at the permissions and sends the pending drops: after each hello of a PC, when somebody asks and every
/// <see cref="TvModuleOptions.PhoneAccessCheckSeconds"/>. The timer leaves the database asleep while no connected PC takes these messages,
/// because the next hello looks anyway, and while the table is known to be empty.
/// </summary>
internal sealed partial class PhoneAccessWorker(
    IServiceScopeFactory scopes, IAgentPresenceReader presence, TimeProvider time, IOptions<TvModuleOptions> options,
    ILogger<PhoneAccessWorker> logger) : BackgroundService, IAgentPresenceListener
{
    private readonly WakeSignal _wake = new();
    private volatile bool _mayHaveRows = true;
    private CancellationToken _stopping;

    /// <summary>A delivery was stored: the timer has something to look at.</summary>
    public void Watch() => _mayHaveRows = true;

    /// <summary>A drop was queued: it goes now if the PC is here.</summary>
    public void Notify()
    {
        Watch();
        _wake.Notify();
    }

    /// <summary>Inside the connection of the agent: only starts the work.</summary>
    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        if (PhoneAccessDrops.Takes(info))
        {
            Watch();
            _ = Task.Run(() => TryAsync(provider => LookAtAsync(provider, info.AgentId, _stopping)));
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _stopping = stoppingToken;
        try
        {
            while (true)
            {
                await _wake.WaitAsync(options.Value.PhoneAccessCheck, time, stoppingToken);
                if (_mayHaveRows && presence.All().Any(PhoneAccessDrops.Takes))
                {
                    await TryAsync(provider => LookAtAllAsync(provider, stoppingToken));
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

        // Each on its own, so that a PC that does not answer delays no other.
        await Task.WhenAll(left.Where(pc => pc.Pending && PhoneAccessDrops.Takes(presence.Get(pc.Slug)))
            .Select(pc => TryAsync(own => own.GetRequiredService<PhoneAccessDrops>().DeliverAsync(pc.Slug, origin: null, cancellationToken))));
    }

    private static async Task LookAtAsync(IServiceProvider provider, string agentSlug, CancellationToken cancellationToken)
    {
        await provider.GetRequiredService<PhoneAccessReconciler>().ReconcileAsync(agentSlug, cancellationToken);
        await provider.GetRequiredService<PhoneAccessDrops>().DeliverAsync(agentSlug, origin: null, cancellationToken);
    }

    private async Task TryAsync(Func<IServiceProvider, Task> work)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            await work(scope.ServiceProvider);
        }
        catch (OperationCanceledException)
        {
        }
#pragma warning disable CA1031 // Nobody waits for it: what is pending stays stored, and the next round tries again.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            Watch();
            LogFailed(ex.GetType().Name);
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "The permissions of the phones on the PCs could not be looked at ({ErrorType}).")]
    private partial void LogFailed(string errorType);
}
