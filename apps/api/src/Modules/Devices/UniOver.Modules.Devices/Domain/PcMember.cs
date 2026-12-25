namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// An account that uses a PC it did not pair, by a link its owner created (ADR 0050). When the access ends the row stays for a while with
/// <see cref="RemovedAt"/>: a link older than that does not bring the account back. The queries of <c>DevicesDbContext</c> leave those
/// rows out by themselves.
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

    public DateTimeOffset? RemovedAt { get; private set; }

    /// <summary>
    /// The shutdown or restart this member asked for last: the id of the countdown, when it happens and the device that asked (the PC only
    /// accepts the cancellation from it). Kept after the access ends, until the PC confirms that it no longer waits.
    /// </summary>
    public Guid? ShutdownId { get; private set; }

    public DateTimeOffset? ShutdownDue { get; private set; }

    public string? ShutdownDeviceId { get; private set; }

    public string? ShutdownDeviceName { get; private set; }

    public static PcMember Create(Guid agentId, Guid userId, PcMemberScopes scopes, Guid grantedBy, DateTimeOffset now) => new()
    {
        AgentId = agentId,
        UserId = userId,
        Scopes = scopes | PcMemberScopes.Control,
        GrantedBy = grantedBy,
        AddedAt = now,
    };

    /// <summary>Another link was accepted: who is a member keeps what they had, and who was removed starts again with only this.</summary>
    public void Accept(PcMemberScopes scopes, Guid grantedBy, DateTimeOffset now)
    {
        if (RemovedAt is null)
        {
            Scopes |= scopes;
            return;
        }

        (Scopes, GrantedBy, AddedAt, LastUsedAt, RemovedAt) = (scopes | PcMemberScopes.Control, grantedBy, now, null, null);
    }

    public void Change(PcMemberScopes scopes) => Scopes = scopes | PcMemberScopes.Control;

    public void Remove(DateTimeOffset now) => RemovedAt = now;
}
