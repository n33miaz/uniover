namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// A shutdown or restart that a member of a shared PC, or who received it from a family, asked for and that may still be counting there: when it happens and the device that asked
/// (the PC only accepts the cancellation from it). Kept after the access ends, until the PC confirms that it no longer waits. There is one
/// row per request, because a request without an answer may have replaced the one before it or not.
/// </summary>
public sealed class PcMemberShutdown
{
    private PcMemberShutdown()
    {
    }

    /// <summary>The countdown: the id of the command that asked for it.</summary>
    public Guid Id { get; private set; }

    public Guid AgentId { get; private set; }

    public Guid UserId { get; private set; }

    public DateTimeOffset AskedAt { get; private set; }

    public DateTimeOffset Due { get; private set; }

    public string? DeviceId { get; private set; }

    public string? DeviceName { get; private set; }

    /// <summary>
    /// When it was decided that this one has to be cancelled. It holds until the PC confirms, even if the account gets the access back.
    /// </summary>
    public DateTimeOffset? CancelRequestedAt { get; private set; }

    /// <summary>The PC has not answered the command yet: that it does not know this countdown may only mean that it is still on its way.</summary>
    public bool AwaitingReply { get; private set; }
}
