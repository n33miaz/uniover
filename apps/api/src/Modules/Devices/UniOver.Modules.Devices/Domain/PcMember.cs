namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// An account that uses a PC it did not pair, by a link its owner created (ADR 0050). When the access ends the row stays for a while with
/// <see cref="RemovedAt"/>: a link older than that does not bring the account back. The queries of <c>DevicesDbContext</c> leave those
/// rows out by themselves. When the access comes back, <see cref="LastRemovedAt"/> keeps refusing the links older than the removal.
/// </summary>
public sealed class PcMember
{
    private PcMember()
    {
    }

    public Guid AgentId { get; private set; }

    public Guid UserId { get; private set; }

    public PcMemberScopes Scopes { get; private set; }

    /// <summary>The account that created the accepted link.</summary>
    public Guid GrantedBy { get; private set; }

    public DateTimeOffset AddedAt { get; private set; }

    /// <summary>The last use, written at most once in each <c>PcSharing:UseMinutes</c>.</summary>
    public DateTimeOffset? LastUsedAt { get; private set; }

    /// <summary>When the access ended; null while the account is a member.</summary>
    public DateTimeOffset? RemovedAt { get; private set; }

    /// <summary>The latest removal, kept when the access comes back. Null in a row that an earlier version removed.</summary>
    public DateTimeOffset? LastRemovedAt { get; private set; }

    /// <summary>The newest of the two, so a row written by an earlier version counts too.</summary>
    private DateTimeOffset? LatestRemoval => LastRemovedAt is null || RemovedAt > LastRemovedAt ? RemovedAt : LastRemovedAt;

    public static PcMember Create(Guid agentId, Guid userId, PcMemberScopes scopes, Guid grantedBy, DateTimeOffset now) => new()
    {
        AgentId = agentId,
        UserId = userId,
        Scopes = scopes | PcMemberScopes.Control,
        GrantedBy = grantedBy,
        AddedAt = now,
    };

    /// <summary>Whether a link created at this moment may still give access: taking the account out is newer than it and wins.</summary>
    public bool Admits(DateTimeOffset linkCreatedAt) => !(LatestRemoval >= linkCreatedAt);

    /// <summary>Another link was accepted: who is a member keeps what they had, and who was removed starts again with only this.</summary>
    public void Accept(PcMemberScopes scopes, Guid grantedBy, DateTimeOffset now)
    {
        if (RemovedAt is null)
        {
            Scopes |= scopes;
            return;
        }

        LastRemovedAt = LatestRemoval;
        (Scopes, GrantedBy, AddedAt, LastUsedAt, RemovedAt) = (scopes | PcMemberScopes.Control, grantedBy, now, null, null);
    }

    public void Change(PcMemberScopes scopes) => Scopes = scopes | PcMemberScopes.Control;

    public void Remove(DateTimeOffset now)
    {
        RemovedAt = now;
        LastRemovedAt = LatestRemoval;
    }
}
