using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Identity.Domain;

/// <summary>Whether a module may be used at an instant, and until when.</summary>
/// <param name="Reason">Why it is closed (<see cref="UsageClosed"/>); null while it is open.</param>
/// <param name="OpensAt">When it opens again; null while open, or when no day of the week allows it.</param>
/// <param name="ClosesAt">When it closes if the use goes on without a stop; null when nothing closes it today.</param>
/// <param name="HoursEndAt">The part of <paramref name="ClosesAt"/> that does not depend on the use.</param>
/// <param name="Left">What is left of the minutes of today; null without a limit of minutes.</param>
public sealed record UsageVerdict(
    string? Reason, DateTimeOffset? OpensAt, DateTimeOffset? ClosesAt, DateTimeOffset? HoursEndAt, TimeSpan? Left)
{
    public bool IsOpen => Reason is null;

    /// <summary>The local day of the account the answer is about; null when the person has no limits.</summary>
    public DateOnly? Day { get; init; }

    /// <summary>When <see cref="Day"/> ends: an open answer is worth nothing after it, because the next day has its own rule.</summary>
    public DateTimeOffset? DayEndsAt { get; init; }
}

/// <summary>Why a module is closed. Stable codes: they go to the client and to the trail.</summary>
public static class UsageClosed
{
    public const string Minutes = "minutes";
    public const string Hours = "hours";
}

/// <summary>The arithmetic of the time of use. Pure: the clock, the time zone and the use come from who calls.</summary>
public static class UsageClock
{
    public static DateOnly DayOf(DateTimeOffset instant, TimeZoneInfo zone) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(instant, zone).DateTime);

    /// <summary>
    /// The instant of a local time, given in minutes from midnight (1440 = midnight of the next day). A time the change of the clock
    /// skips goes one hour ahead, and one it repeats is the first of the two.
    /// </summary>
    public static DateTimeOffset At(DateOnly day, int minute, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(zone);
        var local = day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified).AddMinutes(minute);
        if (zone.IsInvalidTime(local))
        {
            local = local.AddHours(1);
        }

        var offset = zone.IsAmbiguousTime(local) ? zone.GetAmbiguousTimeOffsets(local).Max() : zone.GetUtcOffset(local);
        return new DateTimeOffset(local, offset).ToUniversalTime();
    }

    /// <summary>
    /// The time each day has of use. An action is worth <paramref name="window"/> from its instant; a stretch with a sum is worth at most
    /// one window for each action, and never more than it lasted plus one. What overlaps counts once, and nothing counts after now.
    /// </summary>
    public static IReadOnlyDictionary<DateOnly, TimeSpan> ByDay(
        IEnumerable<UsageStretch> stretches, TimeSpan window, DateTimeOffset now, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(stretches);

        var days = new Dictionary<DateOnly, TimeSpan>();
        DateTimeOffset? covered = null;
        foreach (var stretch in stretches.OrderBy(s => s.From))
        {
            var to = Earliest(now, stretch.To + window, stretch.From + (window * Math.Max(1, Math.Min(stretch.Actions, 100_000))));
            var from = covered > stretch.From ? covered.Value : stretch.From;
            while (from < to)
            {
                var day = DayOf(from, zone);
                var end = Earliest(to, At(day, UsageRules.DayMinutes, zone));
                days[day] = days.GetValueOrDefault(day) + (end - from);
                from = end;
            }

            covered = covered > to ? covered : to;
        }

        return days;
    }

    /// <param name="used">The time of use of today.</param>
    /// <param name="extraMinutes">The minutes given for today, on top of the limit of the day.</param>
    public static UsageVerdict Evaluate(
        IReadOnlyList<DayUsageRule> rules, TimeZoneInfo zone, DateTimeOffset now, TimeSpan used, int extraMinutes)
    {
        ArgumentNullException.ThrowIfNull(rules);

        var today = DayOf(now, zone);
        var rule = RuleOf(rules, today);
        TimeSpan? left = rule?.Minutes is { } minutes ? TimeSpan.FromMinutes(minutes + extraMinutes) - used : null;
        if (left <= TimeSpan.Zero)
        {
            return new UsageVerdict(UsageClosed.Minutes, NextOpening(rules, zone, today), null, null, TimeSpan.Zero);
        }

        var end = At(today, UsageRules.DayMinutes, zone);
        if (rule is { Hours.Count: > 0 })
        {
            var range = rule.Hours.FirstOrDefault(h => now < At(today, h.To, zone));
            if (range is null || now < At(today, range.From, zone))
            {
                var opens = range is null ? NextOpening(rules, zone, today) : At(today, range.From, zone);
                return new UsageVerdict(UsageClosed.Hours, opens, null, null, left);
            }

            end = At(today, range.To, zone);
        }

        // Midnight closes only when the next day does not start open.
        DateTimeOffset? hoursEnd = end == At(today, UsageRules.DayMinutes, zone) && StartsOpen(RuleOf(rules, today.AddDays(1))) ? null : end;
        DateTimeOffset? minutesEnd = left is { } rest && now + rest < end ? now + rest : null;
        return new UsageVerdict(null, null, minutesEnd ?? hoursEnd, hoursEnd, left);
    }

    private static DayUsageRule? RuleOf(IReadOnlyList<DayUsageRule> rules, DateOnly day) => rules.FirstOrDefault(r => r.Day == day.DayOfWeek);

    private static bool StartsOpen(DayUsageRule? rule) =>
        rule is null || (rule.Minutes != 0 && (rule.Hours.Count == 0 || rule.Hours[0].From == 0));

    /// <summary>The first instant that opens after today, looking one whole week ahead (today itself comes back in seven days).</summary>
    private static DateTimeOffset? NextOpening(IReadOnlyList<DayUsageRule> rules, TimeZoneInfo zone, DateOnly today)
    {
        for (var ahead = 1; ahead <= 7; ahead++)
        {
            var day = today.AddDays(ahead);
            var rule = RuleOf(rules, day);
            if (rule?.Minutes != 0)
            {
                return At(day, rule is { Hours.Count: > 0 } ? rule.Hours[0].From : 0, zone);
            }
        }

        return null;
    }

    private static DateTimeOffset Earliest(params ReadOnlySpan<DateTimeOffset> instants)
    {
        var first = instants[0];
        foreach (var instant in instants)
        {
            first = instant < first ? instant : first;
        }

        return first;
    }
}
