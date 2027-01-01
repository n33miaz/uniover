using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Devices.Persistence;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Devices.Audit;

/// <summary>
/// When a person used a PC, their own or one shared with them. A command sent through the server counts when the PC did it, joined with
/// the ones close to it. A direct channel is one stretch, from its opening to the last time it was known to have carried more, also while
/// it is open: the PC does not tell the server what goes by it, so the sum is the one the app sends every minute. What only reads the PC
/// (the state, what is playing) is repeated by the open screen and never gets here.
/// </summary>
internal sealed class PcUsageTimeSource(DevicesDbContext db, PcUsageLedger ledger) : IUsageTimeSource
{
    public string ModulePermission => AccessPermissions.PcModule;

    public async Task<IReadOnlyList<UsageStretch>> ReadAsync(
        Guid userId, DateTimeOffset since, DateTimeOffset until, IReadOnlyCollection<Guid>? things, CancellationToken cancellationToken)
    {
        if (things is { Count: 0 })
        {
            return [];
        }

        // The memory first: what is written between the two readings is then in both, and never in none.
        var uses = ledger.Pending().Where(u => u.UserId == userId && u.To >= since && u.From < until && things?.Contains(u.AgentId) != false).ToDictionary(u => u.Id);
        var saved = await db.PcUsage.AsNoTracking()
            .Where(u => u.UserId == userId && u.LastAt >= since && u.StartedAt < until && (things == null || things.Contains(u.AgentId)))
            .Select(u => new PcUse(u.Id, u.UserId, u.AgentId, u.StartedAt, u.LastAt, u.Actions, false))
            .ToListAsync(cancellationToken);
        foreach (var use in saved)
        {
            uses.TryAdd(use.Id, use);
        }

        if (uses.Count == 0)
        {
            return [];
        }

        var ids = uses.Values.Select(u => u.AgentId).Distinct().ToArray();
        var names = await db.Agents.AsNoTracking().Where(a => ids.Contains(a.Id))
            .ToDictionaryAsync(a => a.Id, a => a.Name, cancellationToken);
        return [.. uses.Values.Select(u => new UsageStretch(userId, u.From, u.To, u.Actions, names.GetValueOrDefault(u.AgentId)))];
    }
}
