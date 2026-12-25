namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>The sharing of a PC by link (<c>Modules:Devices:PcSharing</c>, ADR 0050).</summary>
public sealed class PcSharingOptions
{
    /// <summary>How long a link waits to be accepted.</summary>
    public int LinkHours { get; set; } = 48;

    /// <summary>Links of one PC waiting at the same time.</summary>
    public int MaxLinksPerPc { get; set; } = 5;

    /// <summary>
    /// Days a link that ended and an access that ended stay in the database. Never shorter than the life of a link: the access that ended
    /// is what keeps an older link from bringing the account back.
    /// </summary>
    public int RetentionDays { get; set; } = 30;

    /// <summary>The last use of a member is written at most once in this many minutes: moving the mouse must not write to the database.</summary>
    public int UseMinutes { get; set; } = 10;

    /// <summary>Lines of the history of a shared PC in one answer.</summary>
    public int HistoryItems { get; set; } = 100;

    public TimeSpan LinkLifetime => TimeSpan.FromHours(LinkHours);

    public TimeSpan Retention => TimeSpan.FromDays(RetentionDays);

    public TimeSpan UseInterval => TimeSpan.FromMinutes(UseMinutes);

    internal static bool IsValid(PcSharingOptions o) =>
        o.LinkHours is >= 1 and <= 24 * 30
        && o.MaxLinksPerPc is >= 1 and <= 100
        && o.RetentionDays is >= 1 and <= 3650
        && o.Retention >= o.LinkLifetime
        && o.UseMinutes is >= 1 and <= 24 * 60
        && o.HistoryItems is >= 1 and <= 500;
}
