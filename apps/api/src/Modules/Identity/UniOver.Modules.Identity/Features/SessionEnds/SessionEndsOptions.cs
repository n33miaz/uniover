namespace UniOver.Modules.Identity.Features.SessionEnds;

/// <summary>The stored counts of ended sessions (<c>Modules:Identity:SessionEnds</c>).</summary>
public sealed class SessionEndsOptions
{
    /// <summary>For how many days a daily count is kept (90 by default). It is never less than the longest period of the ranking.</summary>
    public int RetentionDays { get; set; } = 90;

    internal bool IsValid() => RetentionDays is >= SessionEndsHandler.LongDays and <= 3650;
}
