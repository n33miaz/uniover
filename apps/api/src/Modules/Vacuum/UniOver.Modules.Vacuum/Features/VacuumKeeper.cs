using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Messaging;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Vacuum.Domain;
using UniOver.Modules.Vacuum.Persistence;

namespace UniOver.Modules.Vacuum.Features;

/// <summary>
/// Tells each PC every robot it may keep, at its <c>hello</c>, after each change and
/// after a key that may not have arrived, and forgets the ones it confirmed that it erased. The list is always whole, so one that was lost is made good by the next. With the module off nothing is sent.
/// </summary>
internal sealed partial class VacuumKeeper(
    IServiceScopeFactory scopes, VacuumPcTurns turns, IOptions<VacuumModuleOptions> options, ILogger<VacuumKeeper> logger) : IAgentPresenceListener
{
    private readonly object _gate = new();

    /// <summary>The PCs with a list on its way; true when another has to follow it.</summary>
    private readonly Dictionary<string, bool> _sending = new(StringComparer.Ordinal);

    /// <summary>Called inside the connection of the agent: only puts in the queue.</summary>
    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        if (VacuumPcs.Speaks(info))
        {
            Queue(info.AgentId);
        }
    }

    public void Queue(string slug)
    {
        if (!options.Value.Enabled)
        {
            return;
        }

        lock (_gate)
        {
            if (!_sending.TryAdd(slug, false))
            {
                _sending[slug] = true;
                return;
            }
        }

        _ = Task.Run(() => SendAsync(slug));
    }

    private async Task SendAsync(string slug)
    {
        while (true)
        {
            try
            {
                await SendOnceAsync(slug);
            }
#pragma warning disable CA1031 // Nobody waits for this task: the next hello sends the list again.
            catch (Exception ex)
#pragma warning restore CA1031
            {
                LogNotSent(slug, ex.GetType().Name);
            }

            lock (_gate)
            {
                if (!_sending[slug])
                {
                    _sending.Remove(slug);
                    return;
                }

                _sending[slug] = false;
            }
        }
    }

    private async Task SendOnceAsync(string slug)
    {
        // Resolved here and not in the constructor: the gateway depends on the connections, which receive this listener.
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<VacuumDbContext>();
        var pcs = scope.ServiceProvider.GetRequiredService<VacuumPcs>();
        if (!pcs.IsConnected(slug))
        {
            // It hears at its next hello.
            return;
        }

        // Read and sent in the same turn: no key reaches the PC between the two.
        using var turn = await turns.EnterAsync(slug, CancellationToken.None);
        var carriers = await db.Carriers.AsNoTracking().Where(c => c.AgentSlug == slug).ToListAsync();
        var gone = carriers.Where(c => c.State == VacuumCarrierStates.Removing).Select(c => c.RobotId).ToList();
        // Not one that waits: the PC never confirmed its key, and one that it kept without the answer arriving has to leave it. None is
        // on its way now: a key goes in the turn of this list.
        var kept = carriers.Where(c => c.State is VacuumCarrierStates.Ready or VacuumCarrierStates.KeyChanged).Select(c => c.RobotId);
        var answer = await pcs.AskAsync(
            slug, AgentMessageTypes.VacuumKeepV1, new { robotIds = kept }, reply: null, CancellationToken.None);
        if (answer.Refusal is { } refusal)
        {
            LogNotSent(slug, refusal);
        }
        else if (gone.Count > 0)
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            await db.Database.SqlQuery<Guid>(
                $"""SELECT robot_id AS "Value" FROM vacuum.carriers WHERE agent_slug = {slug} ORDER BY robot_id, agent_slug FOR UPDATE""")
                .ToListAsync();
            await db.Carriers
                .Where(c => c.AgentSlug == slug && c.State == VacuumCarrierStates.Removing && gone.Contains(c.RobotId))
                .ExecuteDeleteAsync();
            await transaction.CommitAsync();
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "The list of robot vacuums did not reach the agent {AgentId} ({Reason}); it goes again at its next hello.")]
    private partial void LogNotSent(string agentId, string reason);
}

/// <summary>A PC that was removed, or replaced by another pairing, erases its keys by itself (ADR 0059): here only the rows leave.</summary>
internal sealed class VacuumAgentRevokedHandler(VacuumDbContext db) : IIntegrationEventHandler<AgentRevoked>
{
    public async Task HandleAsync(AgentRevoked integrationEvent, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(integrationEvent);
        var slug = integrationEvent.Slug;
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await db.Database.SqlQuery<Guid>(
            $"""SELECT robot_id AS "Value" FROM vacuum.carriers WHERE agent_slug = {slug} ORDER BY robot_id, agent_slug FOR UPDATE""")
            .ToListAsync(cancellationToken);
        await db.Carriers.Where(c => c.AgentSlug == slug).ExecuteDeleteAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }
}
