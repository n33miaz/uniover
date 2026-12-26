namespace UniOver.Modules.Devices.Features.PcUsageTime;

/// <summary>The time of use of the PC (<c>Modules:Devices:PcUsageTime</c>, ADR 0051).</summary>
public sealed class PcUsageTimeOptions
{
    /// <summary>The panel of a person reads 30 days, and an action just before them may still be worth some minutes.</summary>
    private const int ReadDays = 31;

    /// <summary>
    /// What was used is written at most once in this many seconds, all accounts together. The limits of this instance do not wait for it:
    /// it is what another instance does not see yet, and what is lost if the API stops without warning.
    /// </summary>
    public int SaveSeconds { get; set; } = 60;

    public int RetentionDays { get; set; } = 35;

    public TimeSpan SaveInterval => TimeSpan.FromSeconds(SaveSeconds);

    public TimeSpan Retention => TimeSpan.FromDays(RetentionDays);

    internal static bool IsValid(PcUsageTimeOptions o) =>
        o.SaveSeconds is >= 5 and <= 600
        && o.RetentionDays is >= ReadDays and <= 3650;
}
