using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>What a holder can give: the modules stored in their own account, by what each module says is theirs.</summary>
internal sealed class HouseholdThings(IdentityDbContext db, IEnumerable<IShareableThings> offers)
{
    /// <param name="only">The modules to list; null = all of them.</param>
    public async Task<IReadOnlyList<HouseholdModuleResponse>> ListAsync(
        Guid holderId, CancellationToken ct, IReadOnlySet<string>? only = null)
    {
        var isOwner = await db.Users.AnyAsync(u => u.Id == holderId && u.Role == AccountRoles.Owner, ct);
        var held = isOwner
            ? PermissionCatalog.All
            : PermissionRules.Effective(await db.UserGrants.Where(g => g.UserId == holderId).Select(g => g.Permission).ToListAsync(ct));

        var modules = new List<HouseholdModuleResponse>();
        foreach (var offer in offers.Where(o => only?.Contains(o.ModulePermission) != false))
        {
            if (FamilyRules.ScopesToGive(offer.ModulePermission, held) is { Count: > 0 } scopes)
            {
                modules.Add(new HouseholdModuleResponse(offer.ModulePermission, scopes, await offer.ListAsync(holderId, ct)));
            }
        }

        return modules;
    }

    /// <summary>Whether the holder can give all of it. The answer never says which one is not theirs.</summary>
    /// <param name="forPerson">Chosen for one person, for whom a module with no scopes means nothing of it.</param>
    public async Task<bool> MayGiveAsync(
        Guid holderId, IReadOnlyList<HouseholdShareChoice?>? choices, bool forPerson, CancellationToken ct)
    {
        if (choices is null
            || choices.Any(c => c?.Module is null || c.Scopes is null)
            || choices.DistinctBy(c => (c!.Module, c.ItemId)).Count() != choices.Count)
        {
            return false;
        }

        var offered = choices.Count == 0 ? [] : await ListAsync(holderId, ct, choices.Select(c => c!.Module).ToHashSet(StringComparer.Ordinal));
        return choices.All(c => offered.SingleOrDefault(m => m.Module == c!.Module) is { } module
            && c!.Scopes.All(s => module.Scopes.Contains(s, StringComparer.Ordinal))
            && (c.Scopes.Count > 0 || (forPerson && c.ItemId is null))
            && (c.ItemId is null || module.Things.Any(t => t.Id == c.ItemId)));
    }
}
