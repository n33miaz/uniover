namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// When an account used a PC (ADR 0051), for the time of use: a direct channel, with the id of its session, or the commands sent through
/// the server that came close together. Only instants and a sum: never a key, a text or an address of the network. It is not a trail: it
/// is gone when the time of use no longer reads it.
/// </summary>
public sealed class PcUsage
{
    // For EF Core to read the row.
    private PcUsage()
    {
    }

    public Guid Id { get; private set; }

    /// <summary>Who used the PC, which may not be the account that paired it.</summary>
    public Guid UserId { get; private set; }

    public Guid AgentId { get; private set; }

    /// <summary>The first command, or the opening of the channel.</summary>
    public DateTimeOffset StartedAt { get; private set; }

    /// <summary>The last command, or the last time the channel was known to have carried more.</summary>
    public DateTimeOffset LastAt { get; private set; }

    /// <summary>How many commands, or the seconds in which the channel carried a key or the mouse.</summary>
    public int Actions { get; private set; }
}
