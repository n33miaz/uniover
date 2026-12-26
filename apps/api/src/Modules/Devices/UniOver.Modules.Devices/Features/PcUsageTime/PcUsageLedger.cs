using Microsoft.Extensions.Options;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.PcUsageTime;

/// <summary>A stretch of use, as <see cref="Domain.PcUsage"/> keeps it.</summary>
/// <param name="IsChannel">A direct channel, whose id is the one of its session; otherwise commands sent through the server.</param>
internal sealed record PcUse(
    Guid Id, Guid UserId, Guid AgentId, DateTimeOffset From, DateTimeOffset To, int Actions, bool IsChannel = false);

/// <summary>
/// The use of the PCs not written yet. The path is the one of the mouse, so a command only touches this memory; <see cref="PcUsageWriter"/>
/// writes it from time to time, and <see cref="Audit.PcUsageTimeSource"/> reads it together with the database, so a limit does not wait.
/// </summary>
internal sealed class PcUsageLedger(TimeProvider time, IOptions<DevicesModuleOptions> options)
{
    private readonly object _gate = new();
    private readonly Dictionary<Guid, PcUse> _pending = [];

    /// <summary>Told when there is something to write and there was nothing before.</summary>
    public WakeSignal Wake { get; } = new();

    /// <summary>A command of the person that the PC received through the server, now. The ones close together become one stretch.</summary>
    public void Command(Guid userId, Guid agentId)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            // A write that fails keeps the stretch here: it must not go on growing over the time without use.
            var open = _pending.Values.FirstOrDefault(u =>
                u.UserId == userId && u.AgentId == agentId && !u.IsChannel && now - u.From < options.Value.PcUsageTime.SaveInterval);
            Keep(open is null
                ? new PcUse(IdGenerator.NewId(), userId, agentId, now, now, 1)
                : open with { To = now, Actions = open.Actions + 1 });
        }
    }

    /// <summary>The whole of what a direct channel carried until now: it replaces what was known of the same channel.</summary>
    public void Channel(PcUse use)
    {
        ArgumentNullException.ThrowIfNull(use);
        lock (_gate)
        {
            Keep(use);
        }
    }

    public IReadOnlyList<PcUse> Pending()
    {
        lock (_gate)
        {
            return [.. _pending.Values];
        }
    }

    /// <summary>Forgets what was written. What grew in the meantime stays, with the same id, and is written over the row next time.</summary>
    public void Written(IEnumerable<PcUse> uses)
    {
        ArgumentNullException.ThrowIfNull(uses);
        lock (_gate)
        {
            foreach (var use in uses.Where(u => _pending.TryGetValue(u.Id, out var now) && now == u))
            {
                _pending.Remove(use.Id);
            }
        }
    }

    private void Keep(PcUse use)
    {
        var wasEmpty = _pending.Count == 0;
        _pending[use.Id] = use;
        if (wasEmpty)
        {
            Wake.Notify();
        }
    }
}
