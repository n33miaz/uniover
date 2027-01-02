using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Identity.Domain;

/// <summary>A row of <c>household_shares</c> that may reach the person.</summary>
/// <param name="ForPerson">Made for this person, not for the whole family.</param>
internal sealed record StoredShare(bool ForPerson, string Module, Guid? ItemId, IReadOnlyList<string> Scopes);

/// <summary>A family of someone else the person is in, not paused and not ended when it was read.</summary>
/// <param name="Held">The permissions stored in the account of the holder; null = the owner of the installation, who has all.</param>
internal sealed record StoredMembership(
    Guid HolderId, string Kind, DateTimeOffset? Until, IReadOnlyList<string>? Held, IReadOnlyList<StoredShare> Shares);

/// <summary>What is received in one module and the permissions it brings while it is in force.</summary>
internal sealed record Received(string Module, ReceivedAccess Access, IReadOnlyList<string> Permissions)
{
    public bool IsInForce(DateTimeOffset now) => Access.Until is not { } until || now < until;
}

/// <summary>Who receives what from a family. Pure: the rows and the clock come from who calls.</summary>
internal static class FamilyRules
{
    /// <summary>
    /// The modules that can be shared, their scopes and the permission each scope brings (null: only the one of the module). Files,
    /// unlocking, the edition of shortcuts and the history have no scope: they are never shared.
    /// </summary>
    private static readonly Dictionary<string, Dictionary<string, string?>> Scopes = new(StringComparer.Ordinal)
    {
        [AccessPermissions.TvModule] = new(StringComparer.Ordinal)
        {
            [ShareScopes.Control] = AccessPermissions.TvControl,
            [ShareScopes.Power] = AccessPermissions.TvPower,
            [ShareScopes.Launch] = AccessPermissions.TvLaunch,
        },
        [AccessPermissions.PcModule] = new(StringComparer.Ordinal)
        {
            [ShareScopes.Control] = null,
            [ShareScopes.Screen] = AccessPermissions.PcScreen,
            [ShareScopes.Power] = null,
        },
        [AccessPermissions.ShoppingModule] = new(StringComparer.Ordinal) { [ShareScopes.Use] = null },
        [ClimateAccess.Module] = new(StringComparer.Ordinal) { [ShareScopes.Use] = null },
        [VacuumAccess.Module] = new(StringComparer.Ordinal) { [ShareScopes.Use] = null },
    };

    /// <param name="memberships">Every family the person is in.</param>
    /// <param name="offered">The modules that have an <see cref="IShareableThings"/>.</param>
    public static IReadOnlyList<Received> ReceivedFrom(IEnumerable<StoredMembership> memberships, IReadOnlySet<string> offered) =>
        [.. memberships.SelectMany(m => m.Shares
            .GroupBy(s => s.Module, StringComparer.Ordinal)
            .Where(g => offered.Contains(g.Key))
            .SelectMany(g => InModule(m, g.Key, [.. g])))];

    /// <summary>The scopes of a module that an account with these permissions can give; none when it does not have the module.</summary>
    public static IReadOnlyList<string> ScopesToGive(string module, IReadOnlyList<string> held) =>
        Scopes.TryGetValue(module, out var known) && held.Contains(module, StringComparer.Ordinal)
            ? [.. known.Where(s => s.Value is null || held.Contains(s.Value, StringComparer.Ordinal)).Select(s => s.Key)]
            : [];

    /// <summary>Whether a person of this kind receives, with the rows of <paramref name="after"/>, something they did not with the others.</summary>
    public static bool GivesMore(
        string kindBefore, IEnumerable<StoredShare> before, string kindAfter, IEnumerable<StoredShare> after)
    {
        var had = All(kindBefore, before);
        return All(kindAfter, after).Any(a => !had.Any(h =>
            h.Module == a.Module && (h.Access.ItemId is null || h.Access.ItemId == a.Access.ItemId)
            && a.Access.Scopes.All(s => h.Access.Scopes.Contains(s, StringComparer.Ordinal))));

        static IReadOnlyList<Received> All(string kind, IEnumerable<StoredShare> shares) =>
            ReceivedFrom([new StoredMembership(Guid.Empty, kind, null, Held: null, [.. shares])], Scopes.Keys.ToHashSet(StringComparer.Ordinal));
    }

    private static IEnumerable<Received> InModule(StoredMembership membership, string module, IReadOnlyList<StoredShare> shares)
    {
        // Nobody gives what is not stored in their own account, so what was received is never given again.
        var held = membership.Held is null ? PermissionCatalog.All : PermissionRules.Effective(membership.Held);
        if (!Scopes.TryGetValue(module, out var known) || !held.Contains(module, StringComparer.Ordinal))
        {
            yield break;
        }

        // The rows of the person replace the ones of the family in the whole module, also when they give nothing. A guest has only theirs.
        var forPerson = membership.Kind != HouseholdKinds.Family || shares.Any(s => s.ForPerson);
        foreach (var share in shares.Where(s => s.ForPerson == forPerson))
        {
            var scopes = share.Scopes
                .Where(s => known.TryGetValue(s, out var needed) && (needed is null || held.Contains(needed, StringComparer.Ordinal)))
                .Distinct(StringComparer.Ordinal).ToList();
            if (scopes.Count > 0)
            {
                yield return new Received(
                    module,
                    new ReceivedAccess(membership.HolderId, share.ItemId, scopes, membership.Until),
                    [module, .. scopes.Select(s => known[s]).OfType<string>()]);
            }
        }
    }
}
