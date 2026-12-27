namespace UniOver.Modules.Identity.Features.Households;

/// <summary>Limits of the households (<c>Modules:Identity:Households</c>).</summary>
public sealed class HouseholdOptions
{
    /// <summary>Only 1 is accepted while the database keeps one active household per account.</summary>
    public int MaxPerAccount { get; set; } = 1;

    public int MaxMembers { get; set; } = 8;

    /// <summary>Pending invites of one household at the same time.</summary>
    public int MaxPendingInvites { get; set; } = 5;

    public int InviteHours { get; set; } = 24;

    /// <summary>Whether an active guest account may create a household, join one and receive its ownership.</summary>
    public bool AllowGuests { get; set; } = true;

    /// <summary>
    /// Whether what a family shares is received (<c>Modules__Identity__Households__Shares</c>, on by default). Off, nobody receives
    /// anything and the permissions are only the ones stored in each account; the rows stay for when it is on again.
    /// </summary>
    public bool Shares { get; set; } = true;

    public TimeSpan InviteLifetime => TimeSpan.FromHours(InviteHours);

    internal bool IsValid() =>
        MaxPerAccount == 1 && MaxMembers is >= 2 and <= 100 && MaxPendingInvites is >= 1 and <= 100 && InviteHours is >= 1 and <= 24 * 30;
}
