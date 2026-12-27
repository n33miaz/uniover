using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>Stores the shares of a household or one of its members.</summary>
internal sealed class HouseholdShareStore(IdentityDbContext db, TimeProvider time, IOptions<IdentityModuleOptions> options)
{
    private HouseholdOptions Limits => options.Value.Households;

    public static IReadOnlyList<HouseholdShareChoice> Choices(IEnumerable<HouseholdShare> shares, Guid? userId) =>
        [.. shares.Where(s => s.UserId == userId).Select(s => new HouseholdShareChoice(s.Module, s.ItemId, s.Scopes))];

    public static List<HouseholdShareChoice> ChoicesOf(HouseholdInvite invite) =>
        invite.SharesJson is { } json ? JsonSerializer.Deserialize<List<HouseholdShareChoice>>(json, JsonSerializerOptions.Web)! : [];

    public static IReadOnlyList<StoredShare> Stored(IEnumerable<HouseholdShareChoice> choices, bool forPerson) =>
        [.. choices.Select(c => new StoredShare(forPerson, c.Module, c.ItemId, c.Scopes))];

    /// <summary>The rows of one person, or the ones of the whole family (null).</summary>
    public async Task<IReadOnlyList<StoredShare>> ReadAsync(Guid householdId, Guid? userId, CancellationToken ct) =>
        Stored(Choices(await db.HouseholdShares.AsNoTracking().Where(s => s.HouseholdId == householdId && s.UserId == userId).ToListAsync(ct), userId),
            forPerson: userId is not null);

    /// <summary>Puts these in the place of the ones of the person, or of the family (null). False beyond the limit of the family.</summary>
    public async Task<bool> ReplaceAsync(
        Guid householdId, Guid? userId, IReadOnlyList<HouseholdShareChoice> choices, Guid grantedBy, CancellationToken ct)
    {
        await db.HouseholdShares.Where(s => s.HouseholdId == householdId && s.UserId == userId).ExecuteDeleteAsync(ct);
        if (choices.Count > 0
            && await db.HouseholdShares.CountAsync(s => s.HouseholdId == householdId, ct) + choices.Count > Limits.MaxShares)
        {
            return false;
        }

        db.HouseholdShares.AddRange(choices.Select(c => HouseholdShare.Create(
            householdId, userId, c.Module, c.ItemId, c.Scopes.Distinct(StringComparer.Ordinal), grantedBy, time.GetUtcNow())));
        return true;
    }
}
