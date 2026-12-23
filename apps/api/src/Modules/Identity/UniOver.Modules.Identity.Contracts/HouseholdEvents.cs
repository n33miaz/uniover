using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Contracts;

/// <summary>
/// An account is no longer in a household: it left, was removed, lost its access, or the household ended. Leaves through the
/// Identity outbox in the same transaction as the change. Immutable once published.
/// </summary>
public sealed record HouseholdMemberRemoved(Guid Id, DateTimeOffset OccurredAt, Guid HouseholdId, Guid UserId) : IIntegrationEvent
{
    public const string EventType = "identity.household-member-removed.v1";

    public string Type => EventType;
}

/// <summary>A household ended. One <see cref="HouseholdMemberRemoved"/> per member goes with it. Immutable once published.</summary>
public sealed record HouseholdDeleted(Guid Id, DateTimeOffset OccurredAt, Guid HouseholdId) : IIntegrationEvent
{
    public const string EventType = "identity.household-deleted.v1";

    public string Type => EventType;
}
