using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Contracts;

/// <summary>
/// An invite that shares TVs was accepted. Leaves through the Identity outbox in the SAME transaction that creates the account,
/// and the TV module creates the memberships: it checks again that each TV still belongs to who invited, because the Identity
/// only keeps the ids. Immutable once published.
/// </summary>
/// <param name="UserId">The account the invite created.</param>
/// <param name="InvitedBy">Who created the invite and has to own the TVs.</param>
/// <param name="TvIds">The TVs chosen in the invite, without repetition.</param>
public sealed record GuestInviteTvsShared(
    Guid Id, DateTimeOffset OccurredAt, Guid UserId, Guid InvitedBy, IReadOnlyList<Guid> TvIds) : IIntegrationEvent
{
    public const string EventType = "identity.guest-invite-tvs-shared.v1";

    public string Type => EventType;
}
