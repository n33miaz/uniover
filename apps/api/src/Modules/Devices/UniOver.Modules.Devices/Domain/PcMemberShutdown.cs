namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// A shutdown or restart a member of a shared PC asked for and that may still be counting there: when it happens and the device that asked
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
}
