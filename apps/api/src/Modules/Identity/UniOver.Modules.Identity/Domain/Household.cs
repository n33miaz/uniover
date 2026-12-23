using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// A standing circle of accounts that accepted each other. It grants nothing by itself: it only says with whom each person may
/// choose to share. In this module "family" already means the chain of refresh tokens of a session, hence the name.
/// </summary>
public sealed class Household
{
    /// <summary>In code points, like <see cref="DisplayNameRules.MaxLength"/>.</summary>
    public const int NameMaxLength = 40;

    // For EF Core.
    private Household()
    {
    }

    public Guid Id { get; private set; }

    public string Name { get; private set; } = string.Empty;

    /// <summary>The one member who invites, removes, renames and deletes.</summary>
    public Guid OwnerUserId { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset? DeletedAt { get; private set; }

    /// <param name="name">Already through <see cref="NormalizeName"/>.</param>
    public static Household Create(string name, Guid ownerUserId, DateTimeOffset now) =>
        new() { Id = IdGenerator.NewId(), Name = name, OwnerUserId = ownerUserId, CreatedAt = now };

    public static DisplayNameResult NormalizeName(string? raw)
    {
        var name = DisplayNameRules.Normalize(raw);
        return name.Value is { } value && value.EnumerateRunes().Count() > NameMaxLength
            ? new DisplayNameResult(null, DisplayNameError.TooLong)
            : name;
    }

    public void Rename(string name) => Name = name;

    public void TransferTo(Guid userId) => OwnerUserId = userId;

    public void Delete(DateTimeOffset now) => DeletedAt ??= now;
}

/// <summary>An account in a household. The row stays when the person leaves and is used again if they come back.</summary>
public sealed class HouseholdMember
{
    // For EF Core.
    private HouseholdMember()
    {
    }

    public Guid HouseholdId { get; private set; }

    public Guid UserId { get; private set; }

    public DateTimeOffset JoinedAt { get; private set; }

    /// <summary>Who created the invite; null for who created the household.</summary>
    public Guid? InvitedBy { get; private set; }

    public DateTimeOffset? RemovedAt { get; private set; }

    public static HouseholdMember Create(Guid householdId, Guid userId, Guid? invitedBy, DateTimeOffset now) =>
        new() { HouseholdId = householdId, UserId = userId, InvitedBy = invitedBy, JoinedAt = now };

    public void Rejoin(Guid invitedBy, DateTimeOffset now) => (InvitedBy, JoinedAt, RemovedAt) = (invitedBy, now, null);

    public void Remove(DateTimeOffset now) => RemovedAt ??= now;
}

/// <summary>An invite for an account that already exists. Single use, with a deadline; only the hash of the secret is stored.</summary>
public sealed class HouseholdInvite
{
    // For EF Core.
    private HouseholdInvite()
    {
    }

    public Guid Id { get; private set; }

    public Guid HouseholdId { get; private set; }

    public byte[] TokenHash { get; private set; } = [];

    public Guid CreatedBy { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset ExpiresAt { get; private set; }

    public DateTimeOffset? UsedAt { get; private set; }

    public Guid? UsedBy { get; private set; }

    public DateTimeOffset? RevokedAt { get; private set; }

    public static HouseholdInvite Create(Guid householdId, byte[] tokenHash, Guid createdBy, DateTimeOffset now, TimeSpan validFor) =>
        new()
        {
            Id = IdGenerator.NewId(),
            HouseholdId = householdId,
            TokenHash = tokenHash,
            CreatedBy = createdBy,
            CreatedAt = now,
            ExpiresAt = now + validFor,
        };
}
