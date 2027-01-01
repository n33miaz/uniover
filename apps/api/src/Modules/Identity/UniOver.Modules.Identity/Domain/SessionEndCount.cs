namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// How many sessions ended in one day (UTC) for one reason in one kind of device. Every field but the day and the number comes from
/// a closed list: there is no account, IP, token or <c>User-Agent</c>, the same rule of the "Session ended" log line.
/// </summary>
public sealed class SessionEndCount
{
    public const int MaxTextLength = 32;

    public DateOnly Day { get; set; }

    public required string Reason { get; set; }

    public required string Browser { get; set; }

    public required string Platform { get; set; }

    /// <summary><c>yes</c>, <c>no</c> or <c>unknown</c>, as in the log line.</summary>
    public required string Installed { get; set; }

    public long Count { get; set; }
}
