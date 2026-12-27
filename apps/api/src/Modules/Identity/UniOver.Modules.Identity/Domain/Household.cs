using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// The family of the account that holds it: the people who accepted its invite, who receive what the holder shares
/// (<see cref="HouseholdShare"/>) and nothing else. In this module "family" already means the chain of refresh tokens of a session,
/// hence the name.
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

    public void Delete(DateTimeOffset now) => DeletedAt ??= now;
}

/// <summary>How a person is in a household. Stable text, stored in the member and in the invite.</summary>
public static class HouseholdKinds
{
    /// <summary>Receives what is shared with the whole family.</summary>
    public const string Family = "family";

    /// <summary>Receives only what was chosen for them.</summary>
    public const string Guest = "guest";

    public static bool IsKnown(string? kind) => kind is Family or Guest;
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

    /// <summary>One of <see cref="HouseholdKinds"/>.</summary>
    public string Kind { get; private set; } = HouseholdKinds.Family;

    /// <summary>The first instant without the access; null = no end. Nothing runs at that instant: each check compares it.</summary>
    public DateTimeOffset? Until { get; private set; }

    /// <summary>The choice that gave <see cref="Until"/> (<c>day</c>, <c>hours:3</c>), to repeat it when the access is extended.</summary>
    public string? Length { get; private set; }

    public DateTimeOffset? PausedAt { get; private set; }

    public static HouseholdMember Create(Guid householdId, Guid userId, Guid? invitedBy, DateTimeOffset now) =>
        new() { HouseholdId = householdId, UserId = userId, InvitedBy = invitedBy, JoinedAt = now };

    /// <summary>Starts again: nothing of the previous stay comes back, neither its kind nor its end.</summary>
    public void Rejoin(Guid invitedBy, DateTimeOffset now)
    {
        (InvitedBy, JoinedAt, RemovedAt) = (invitedBy, now, null);
        (Kind, Until, Length, PausedAt) = (HouseholdKinds.Family, null, null, null);
    }

    /// <param name="kind">One of <see cref="HouseholdKinds"/>.</param>
    /// <param name="length">The choice, as <see cref="FamilyLengths"/> stores it.</param>
    /// <param name="until">The end the server computed from it.</param>
    public void Set(string kind, string? length, DateTimeOffset? until) => (Kind, Length, Until) = (kind, length, until);

    public bool HasEnded(DateTimeOffset now) => Until <= now;

    public void Pause(DateTimeOffset now) => PausedAt ??= now;

    public void Resume() => PausedAt = null;

    public void Remove(DateTimeOffset now) => RemovedAt ??= now;
}

/// <summary>An invite for one person, who has an account or creates one with it. Single use, with a deadline; only the hash of the secret is stored.</summary>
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

    /// <summary>The <see cref="HouseholdMember.Kind"/> of who accepts.</summary>
    public string Kind { get; private set; } = HouseholdKinds.Family;

    /// <summary>The <see cref="HouseholdMember.Length"/> of who accepts, counted from the acceptance.</summary>
    public string? Length { get; private set; }

    /// <summary>Only for a weekend or a chosen day: the end is already known when the invite is created, which expires with it.</summary>
    public DateTimeOffset? Until { get; private set; }

    /// <summary>What is chosen for the person who accepts (JSON); null = nothing of their own.</summary>
    public string? SharesJson { get; private set; }

    public static HouseholdInvite Create(
        Guid householdId, byte[] tokenHash, Guid createdBy, DateTimeOffset now, TimeSpan validFor,
        string kind = HouseholdKinds.Family, string? length = null, DateTimeOffset? until = null, string? sharesJson = null) =>
        new()
        {
            Id = IdGenerator.NewId(),
            HouseholdId = householdId,
            TokenHash = tokenHash,
            CreatedBy = createdBy,
            CreatedAt = now,
            ExpiresAt = until < now + validFor ? until.Value : now + validFor,
            Kind = kind,
            Length = length,
            Until = until,
            SharesJson = sharesJson,
        };
}

/// <summary>Something of the holder that the household receives. Only ids: the module confirms whose the thing is.</summary>
public sealed class HouseholdShare
{
    // For EF Core.
    private HouseholdShare()
    {
    }

    public Guid Id { get; private set; }

    public Guid HouseholdId { get; private set; }

    /// <summary>Who receives it; null = the whole family.</summary>
    public Guid? UserId { get; private set; }

    /// <summary>The permission of the module (<c>module:tv</c>).</summary>
    public string Module { get; private set; } = string.Empty;

    /// <summary>The thing; null = everything of the holder in the module, also what comes later.</summary>
    public Guid? ItemId { get; private set; }

    /// <summary>What may be done. Empty = nothing of this module, which is how one person is left out of what the family has.</summary>
    public string[] Scopes { get; private set; } = [];

    public Guid GrantedBy { get; private set; }

    public DateTimeOffset GrantedAt { get; private set; }

    public static HouseholdShare Create(
        Guid householdId, Guid? userId, string module, Guid? itemId, IEnumerable<string> scopes, Guid grantedBy, DateTimeOffset now) =>
        new()
        {
            Id = IdGenerator.NewId(),
            HouseholdId = householdId,
            UserId = userId,
            Module = module,
            ItemId = itemId,
            Scopes = [.. scopes],
            GrantedBy = grantedBy,
            GrantedAt = now,
        };
}
