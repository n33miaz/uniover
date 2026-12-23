using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Adapters;

internal sealed class HouseholdDirectory(IdentityDbContext db) : IHouseholdDirectory
{
    public Task<bool> SharesHouseholdAsync(Guid userId, Guid otherUserId, CancellationToken cancellationToken = default) =>
        userId == otherUserId
            ? Task.FromResult(false)
            : db.HouseholdMembers.AnyAsync(
                m => m.UserId == userId && m.RemovedAt == null
                    && db.HouseholdMembers.Any(o => o.HouseholdId == m.HouseholdId && o.UserId == otherUserId && o.RemovedAt == null),
                cancellationToken);

    public async Task<HouseholdCircle?> MembersOfAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var members = await db.HouseholdMembers.AsNoTracking()
            .Where(m => m.RemovedAt == null
                && db.HouseholdMembers.Any(o => o.HouseholdId == m.HouseholdId && o.UserId == userId && o.RemovedAt == null))
            .OrderBy(m => m.JoinedAt).ThenBy(m => m.UserId)
            .Select(m => new { m.HouseholdId, m.UserId })
            .ToListAsync(cancellationToken);
        return members.Count == 0 ? null : new HouseholdCircle(members[0].HouseholdId, [.. members.Select(m => m.UserId)]);
    }
}
