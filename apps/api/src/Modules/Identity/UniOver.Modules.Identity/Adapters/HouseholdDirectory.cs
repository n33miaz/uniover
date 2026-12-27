using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Adapters;

internal sealed class HouseholdDirectory(IdentityDbContext db, TimeProvider time) : IHouseholdDirectory
{
    public async Task<bool> SharesHouseholdAsync(Guid userId, Guid otherUserId, CancellationToken cancellationToken = default)
    {
        var active = Active();
        return userId != otherUserId && await active.AnyAsync(
            m => m.UserId == userId && active.Any(o => o.HouseholdId == m.HouseholdId && o.UserId == otherUserId), cancellationToken);
    }

    public async Task<IReadOnlyList<HouseholdCircle>> MembersOfAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var active = Active();
        var members = await active.AsNoTracking()
            .Where(m => active.Any(o => o.HouseholdId == m.HouseholdId && o.UserId == userId))
            .OrderBy(m => m.JoinedAt).ThenBy(m => m.UserId)
            .Select(m => new { m.HouseholdId, m.UserId })
            .ToListAsync(cancellationToken);
        return [.. members.GroupBy(m => m.HouseholdId).Select(g => new HouseholdCircle(g.Key, [.. g.Select(m => m.UserId)]))];
    }

    private IQueryable<HouseholdMember> Active()
    {
        var now = time.GetUtcNow();
        return db.HouseholdMembers.Where(m => m.RemovedAt == null && m.PausedAt == null && (m.Until == null || m.Until > now));
    }
}
