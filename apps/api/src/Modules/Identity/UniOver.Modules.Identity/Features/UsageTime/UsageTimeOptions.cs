using System.Collections.Concurrent;

namespace UniOver.Modules.Identity.Features.UsageTime;

/// <summary>How the time of use is counted and enforced (<c>Modules:Identity:Usage</c>).</summary>
public sealed class UsageTimeOptions
{
    public const int TimeZoneMaxLength = 64;

    /// <summary>The time zone of an account that has none of its own (IANA).</summary>
    public string TimeZone { get; set; } = "America/Sao_Paulo";

    /// <summary>The offset of <see cref="TimeZone"/> when the server has no time zone data: the limits keep working.</summary>
    public int TimeZoneFallbackMinutes { get; set; } = -180;

    /// <summary>For how many minutes one action counts as use, when no other comes.</summary>
    public int ActivityMinutes { get; set; } = 5;

    /// <summary>How many minutes before a module closes the person is warned.</summary>
    public int WarnMinutes { get; set; } = 5;

    /// <summary>For how long an answer of the limits is reused; a change made in this instance holds at once.</summary>
    public int CacheSeconds { get; set; } = 30;

    /// <summary>For how long a person who stopped asking is still followed, so that an open channel ends with the minutes.</summary>
    public int FollowMinutes { get; set; } = 60;

    /// <summary>How many separate parts of one day can be allowed.</summary>
    public int MaxHourRanges { get; set; } = 4;

    /// <summary>The most minutes one gift for today can have.</summary>
    public int MaxExtraMinutes { get; set; } = 240;

    internal TimeSpan ActivityWindow => TimeSpan.FromMinutes(ActivityMinutes);

    internal TimeSpan CacheLifetime => TimeSpan.FromSeconds(CacheSeconds);

    internal bool IsValid() =>
        TimeZone is { Length: > 0 and <= TimeZoneMaxLength }
        && TimeZoneFallbackMinutes is >= -14 * 60 and <= 14 * 60
        && ActivityMinutes is >= 1 and <= 60
        && WarnMinutes is >= 1 and <= 60
        && CacheSeconds is >= 1 and <= 600
        && FollowMinutes is >= 1 and <= 24 * 60
        && MaxHourRanges is >= 1 and <= 24
        && MaxExtraMinutes is >= 1 and <= 24 * 60;

    /// <summary>The time zone of an account: its own, else the default. A name the server does not know falls to the next.</summary>
    internal TimeZoneInfo ZoneOf(string? accountZone)
    {
        if ((IsKnownZone(accountZone) && TimeZoneInfo.TryFindSystemTimeZoneById(accountZone!, out var zone))
            || TimeZoneInfo.TryFindSystemTimeZoneById(TimeZone, out zone))
        {
            return zone;
        }

        return Fallbacks.GetOrAdd((TimeZone, TimeZoneFallbackMinutes), key =>
            TimeZoneInfo.CreateCustomTimeZone(key.Name, TimeSpan.FromMinutes(key.Offset), key.Name, key.Name));
    }

    private static readonly ConcurrentDictionary<(string Name, int Offset), TimeZoneInfo> Fallbacks = new();

    /// <summary>An IANA name the server knows ("UTC" or "Area/City").</summary>
    internal static bool IsKnownZone(string? name) =>
        name is { Length: > 0 and <= TimeZoneMaxLength }
        && (name == "UTC" || name.Contains('/', StringComparison.Ordinal))
        && TimeZoneInfo.TryFindSystemTimeZoneById(name, out _);
}
