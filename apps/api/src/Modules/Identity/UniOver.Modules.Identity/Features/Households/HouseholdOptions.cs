using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>Limits of the households (<c>Modules:Identity:Households</c>).</summary>
public sealed class HouseholdOptions
{
    /// <summary>The families an account is in, its own included. One that ended counts until the person leaves it or it is cleaned.</summary>
    public int MaxPerAccount { get; set; } = 10;

    /// <summary>The people in a family, the holder included. Who ended does not count, and needs a place to be brought back.</summary>
    public int MaxMembers { get; set; } = 20;

    /// <summary>What one family can have shared, counting what is chosen for each person.</summary>
    public int MaxShares { get; set; } = 200;

    /// <summary>Pending invites of one household at the same time.</summary>
    public int MaxPendingInvites { get; set; } = 5;

    public int InviteHours { get; set; } = 48;

    /// <summary>
    /// How many new accounts the links of one holder create, in all, when the holder is neither the owner of the installation nor an
    /// administrator of people. 0 = none.
    /// </summary>
    public int MaxNewAccounts { get; set; } = 5;

    /// <summary>
    /// The permissions stored in an account created by a link, which serve only what is its own. Absent =
    /// <see cref="PermissionRules.OwnDevices"/>; an empty value = none. It is not filled here because the configuration adds to a list
    /// that has a default instead of replacing it.
    /// </summary>
    public string[]? NewAccountPermissions { get; set; }

    /// <summary>For how many days after the end a person can be brought back. Then the membership is deleted, in the daily cleaning.</summary>
    public int ReturnDays { get; set; } = 30;

    /// <summary>Whether an active guest account may create a household and join one.</summary>
    public bool AllowGuests { get; set; } = true;

    /// <summary>
    /// Whether what a family shares is received (<c>Modules__Identity__Households__Shares</c>, on by default). Off, nobody receives
    /// anything and the permissions are only the ones stored in each account; the rows stay for when it is on again.
    /// </summary>
    public bool Shares { get; set; } = true;

    internal IReadOnlyList<string> GrantedToNewAccounts => NewAccountPermissions ?? PermissionRules.OwnDevices;

    public TimeSpan InviteLifetime => TimeSpan.FromHours(InviteHours);

    // The invites end before who ended is deleted: a deleted person has no row left to refuse an older link.
    internal bool IsValid() =>
        MaxPerAccount is >= 1 and <= 100 && MaxMembers is >= 2 and <= 100 && MaxShares is >= 1 and <= 1000
        && MaxPendingInvites is >= 1 and <= 100 && InviteHours is >= 1 and <= 24 * 30 && MaxNewAccounts is >= 0 and <= 100
        && ReturnDays is >= 1 and <= 365 && InviteHours <= ReturnDays * 24
        && (GrantedToNewAccounts.Count == 0 || PermissionRules.Validate(GrantedToNewAccounts).IsValid);
}
