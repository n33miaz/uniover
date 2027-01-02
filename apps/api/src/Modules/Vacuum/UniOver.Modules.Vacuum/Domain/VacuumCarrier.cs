namespace UniOver.Modules.Vacuum.Domain;

/// <summary>A PC that keeps the key of a robot, or that is about to receive or to erase it. The key itself is only in the PC.</summary>
public sealed class VacuumCarrier
{
    /// <summary>As many robots as a PC keeps (<c>vacuum.keep.v1</c>).</summary>
    public const int MaxPerPc = 8;

    /// <summary>The PC ends a delivery after this long (<c>contracts/README.md</c>).</summary>
    public static readonly TimeSpan DeliveryTime = TimeSpan.FromMinutes(5);

    public Guid RobotId { get; set; }

    /// <summary>The slug, which is the <c>agentId</c> of the messages. A slug is never of another PC later.</summary>
    public string AgentSlug { get; set; } = string.Empty;

    /// <summary>When the PC confirmed the key; before that, when the delivery began.</summary>
    public DateTimeOffset Since { get; set; }

    public string State { get; set; } = VacuumCarrierStates.Waiting;

    /// <summary>The delivery that waits for the key; null when there is none or it was already used.</summary>
    public Guid? TransferId { get; set; }

    /// <summary>The connection on which that delivery began, the only one that it may use.</summary>
    public Guid? TransferSession { get; set; }

    /// <summary>When that delivery ends.</summary>
    public DateTimeOffset? TransferUntil { get; set; }
}

public static class VacuumCarrierStates
{
    /// <summary>The delivery began and the PC did not confirm the key.</summary>
    public const string Waiting = "waiting";

    public const string Ready = "ready";

    /// <summary>The robot refused the key that the PC keeps: no command goes to it until it receives the key again.</summary>
    public const string KeyChanged = "key_changed";

    /// <summary>Taken away, and the PC did not confirm that it erased the key.</summary>
    public const string Removing = "removing";
}
