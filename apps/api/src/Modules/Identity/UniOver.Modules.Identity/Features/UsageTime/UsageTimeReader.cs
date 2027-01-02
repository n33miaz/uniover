using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Identity.Features.UsageTime;

/// <summary>A part of a day, in the local time of the account.</summary>
/// <param name="From"><c>HH:mm</c>.</param>
/// <param name="To"><c>HH:mm</c>; <c>24:00</c> is the end of the day.</param>
internal sealed record UsageHours(string? From, string? To);

/// <summary>What a day of the week allows.</summary>
/// <param name="Day"><c>monday</c> to <c>sunday</c>.</param>
/// <param name="Minutes">Minutes of use in the day; null = no limit, 0 = none.</param>
/// <param name="Hours">When it may be used; empty or null = the whole day.</param>
internal sealed record UsageDayLimit(string? Day, int? Minutes = null, IReadOnlyList<UsageHours>? Hours = null);

/// <param name="Day">The local day, <c>yyyy-MM-dd</c>. Days without use are not in the list.</param>
internal sealed record UsageDay(DateOnly Day, int Minutes);

internal sealed record UsageTotals(int Last7Days, int Last30Days);

/// <summary>The use, the limits and what the limits did, in one module.</summary>
/// <param name="Measured">Whether the module reports the time of use. When false the hours are enforced, but the minutes stay at zero.</param>
/// <param name="Open">Whether the limits let the person in now (the permission is another matter).</param>
/// <param name="Reason"><c>minutes</c> or <c>hours</c> while closed.</param>
/// <param name="OpensAt">When it opens again; null while open or when no day allows it.</param>
/// <param name="ClosesAt">When it closes if the use goes on without a stop; null when nothing closes it today.</param>
/// <param name="Warning">It closes in a few minutes: time to warn the person.</param>
/// <param name="MinutesLeftToday">Null without a limit of minutes today.</param>
/// <param name="Limits">The days that have a limit.</param>
/// <param name="TimesClosed">How many times a limit closed it, once for each day and reason.</param>
/// <param name="ExtraMinutes">The minutes given on top of the limits.</param>
internal sealed record ModuleUsage(
    string Module,
    bool Measured,
    bool Open,
    string? Reason,
    DateTimeOffset? OpensAt,
    DateTimeOffset? ClosesAt,
    bool Warning,
    int MinutesUsedToday,
    int? MinutesLeftToday,
    int ExtraMinutesToday,
    int MinutesLast7Days,
    int MinutesLast30Days,
    IReadOnlyList<UsageDay> Days,
    IReadOnlyList<UsageDayLimit> Limits,
    UsageTotals TimesClosed,
    UsageTotals ExtraMinutes);

/// <summary>A device the person used, by the name its owner gave to it.</summary>
internal sealed record UsedDevice(string Module, string Name, DateTimeOffset LastUsedAt);

/// <summary>The time of use of one person. Never a key, a text, an e-mail, an address of the network or the content of anything.</summary>
/// <param name="TimeZone">The time zone of the days and hours (IANA).</param>
internal sealed record PersonTime(
    string TimeZone, DateTimeOffset? LastActivityAt, IReadOnlyList<ModuleUsage> Modules, IReadOnlyList<UsedDevice> Devices);

/// <summary>The use of one module, only of the things of the head of a family.</summary>
/// <param name="Measured">Whether the module reports the time of use.</param>
internal sealed record FamilyModuleUsage(
    string Module, bool Measured, int MinutesUsedToday, int MinutesLast7Days, int MinutesLast30Days, IReadOnlyList<UsageDay> Days);

/// <summary>
/// What the head of a family sees of a member (ADR 0064). The limits of the account, what is left of them and what they closed are not here:
/// they are about the whole account, and would tell of use somewhere else.
/// </summary>
/// <param name="TimeZone">The time zone of the days (IANA): the one of the member. Null with no shared device: there are no days to read.</param>
internal sealed record FamilyTime(
    string? TimeZone, DateTimeOffset? LastActivityAt, IReadOnlyList<FamilyModuleUsage> Modules, IReadOnlyList<UsedDevice> Devices);

/// <summary>Reads the limits and the use of one person, for the gate and for the panels.</summary>
internal sealed class UsageTimeReader(IdentityDbContext db, IEnumerable<IUsageTimeSource> sources, IOptions<IdentityModuleOptions> options)
{
    public const int PanelDays = 30;
    private const int WeekDays = 7;

    private UsageTimeOptions Settings => options.Value.Usage;

    /// <summary>The days of a panel, in the time zone of the account.</summary>
    private sealed record Period(string ZoneName, TimeZoneInfo Zone, DateOnly Today, DateOnly FirstDay, DateOnly WeekDay)
    {
        public DateTimeOffset Since => UsageClock.At(FirstDay, 0, Zone);
    }

    /// <summary>What the stretches of one module are worth, the same for every panel.</summary>
    private sealed record Measure(
        TimeSpan UsedToday, int Last7Days, int Last30Days, IReadOnlyList<UsageDay> Days, IReadOnlyList<UsedDevice> Devices, DateTimeOffset? LastAt);

    /// <summary>What the limits say now; null when the person has none in the module.</summary>
    public async Task<UsageVerdict?> VerdictAsync(Guid userId, string module, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var stored = await db.UsageLimits.AsNoTracking()
            .Where(l => l.UserId == userId && l.Module == module)
            .Select(l => new { l.DaysJson, Zone = db.Users.Where(u => u.Id == userId).Select(u => u.TimeZone).FirstOrDefault() })
            .SingleOrDefaultAsync(cancellationToken);
        if (stored is null)
        {
            return null;
        }

        var rules = UsageRules.Read(stored.DaysJson);
        var zone = Settings.ZoneOf(stored.Zone);
        var today = UsageClock.DayOf(now, zone);
        var dayEnds = UsageClock.At(today, UsageRules.DayMinutes, zone);

        // Without a limit of minutes today, the use does not have to be read.
        if (!rules.Any(r => r.Day == today.DayOfWeek && r.Minutes is not null))
        {
            return UsageClock.Evaluate(rules, zone, now, TimeSpan.Zero, 0) with { Day = today, DayEndsAt = dayEnds };
        }

        var extra = await db.UsageExtras.Where(e => e.UserId == userId && e.Module == module && e.Day == today)
            .SumAsync(e => e.Minutes, cancellationToken);
        var since = UsageClock.At(today, 0, zone) - Settings.ActivityWindow;
        var used = UsageClock.ByDay(
            await ReadAsync(userId, module, since, now, things: null, cancellationToken), Settings.ActivityWindow, now, zone);
        return UsageClock.Evaluate(rules, zone, now, used.GetValueOrDefault(today), extra) with { Day = today, DayEndsAt = dayEnds };
    }

    public async Task<PersonTime> DescribeAsync(Guid userId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var period = await PeriodAsync(userId, now, cancellationToken);
        var (_, zone, today, firstDay, weekDay) = period;
        var since = period.Since;
        var weekSince = UsageClock.At(weekDay, 0, zone);

        var limits = await db.UsageLimits.AsNoTracking().Where(l => l.UserId == userId)
            .ToDictionaryAsync(l => l.Module, l => UsageRules.Read(l.DaysJson), cancellationToken);
        var extras = await db.UsageExtras.AsNoTracking().Where(e => e.UserId == userId && e.Day >= firstDay)
            .Select(e => new { e.Module, e.Day, e.Minutes }).ToListAsync(cancellationToken);
        var closed = await db.LoginAudit.AsNoTracking()
            .Where(a => a.UserId == userId && a.Event == AuditEvents.UsageTimeClosed && a.OccurredAt >= since && a.Detail != null)
            .Select(a => new { a.Detail, a.OccurredAt }).ToListAsync(cancellationToken);

        var modules = new List<ModuleUsage>();
        var devices = new List<UsedDevice>();
        DateTimeOffset? lastActivity = null;
        foreach (var module in UsageRules.Modules)
        {
            // One action just before the period may still be worth some minutes inside it.
            var use = MeasureOf(
                module, await ReadAsync(userId, module, since - Settings.ActivityWindow, now, things: null, cancellationToken), period, now);
            lastActivity = Latest(lastActivity, use.LastAt);
            devices.AddRange(use.Devices);

            var rules = limits.GetValueOrDefault(module) ?? [];
            var given = extras.Where(e => e.Module == module).ToList();
            var extraToday = given.Where(e => e.Day == today).Sum(e => e.Minutes);
            var verdict = UsageClock.Evaluate(rules, zone, now, use.UsedToday, extraToday);
            var times = closed.Where(c => c.Detail!.StartsWith(module + "|", StringComparison.Ordinal)).ToList();
            modules.Add(new ModuleUsage(
                module,
                IsMeasured(module),
                verdict.IsOpen,
                verdict.Reason,
                verdict.OpensAt,
                verdict.ClosesAt,
                verdict.ClosesAt - now <= TimeSpan.FromMinutes(Settings.WarnMinutes),
                Whole(use.UsedToday),
                verdict.Left is { } left ? (int)Math.Ceiling(left.TotalMinutes) : null,
                extraToday,
                use.Last7Days,
                use.Last30Days,
                use.Days,
                [.. rules.Select(ToView)],
                new UsageTotals(times.Count(c => c.OccurredAt >= weekSince), times.Count),
                new UsageTotals(given.Where(e => e.Day >= weekDay).Sum(e => e.Minutes), given.Sum(e => e.Minutes))));
        }

        return new PersonTime(period.ZoneName, lastActivity, modules, [.. devices.OrderByDescending(d => d.LastUsedAt)]);
    }

    /// <summary>The use of these things alone, counted as in <see cref="DescribeAsync"/>.</summary>
    /// <param name="from">Nothing before it counts; of what was going on then, only the rest.</param>
    /// <param name="things">By the permission of the module; of one that is not here nothing is read.</param>
    public async Task<FamilyTime> DescribeThingsAsync(
        Guid userId, DateTimeOffset from, IReadOnlyDictionary<string, IReadOnlyCollection<Guid>> things, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var period = await PeriodAsync(userId, now, cancellationToken);
        var since = period.Since - Settings.ActivityWindow;
        since = from > since ? from : since;

        var modules = new List<FamilyModuleUsage>();
        var devices = new List<UsedDevice>();
        DateTimeOffset? lastActivity = null;
        foreach (var module in UsageRules.Modules)
        {
            var stretches = things.TryGetValue(module, out var ids)
                ? await ReadAsync(userId, module, since, now, ids, cancellationToken)
                : [];
            var use = MeasureOf(module, [.. stretches.Select(s => s.From < from ? s with { From = from } : s)], period, now);
            lastActivity = Latest(lastActivity, use.LastAt);
            devices.AddRange(use.Devices);
            modules.Add(new FamilyModuleUsage(
                module, IsMeasured(module), Whole(use.UsedToday), use.Last7Days, use.Last30Days, use.Days));
        }

        return new FamilyTime(
            things.Count > 0 ? period.ZoneName : null, lastActivity, modules, [.. devices.OrderByDescending(d => d.LastUsedAt)]);
    }

    private async Task<Period> PeriodAsync(Guid userId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var accountZone = await db.Users.Where(u => u.Id == userId).Select(u => u.TimeZone).SingleOrDefaultAsync(cancellationToken);
        var zone = Settings.ZoneOf(accountZone);
        var today = UsageClock.DayOf(now, zone);
        return new Period(
            UsageTimeOptions.IsKnownZone(accountZone) ? accountZone! : Settings.TimeZone,
            zone, today, today.AddDays(1 - PanelDays), today.AddDays(1 - WeekDays));
    }

    private Measure MeasureOf(string module, IReadOnlyList<UsageStretch> stretches, Period period, DateTimeOffset now)
    {
        var days = UsageClock.ByDay(stretches, Settings.ActivityWindow, now, period.Zone).Where(d => d.Key >= period.FirstDay)
            .OrderBy(d => d.Key).ToDictionary(d => d.Key, d => d.Value);
        return new Measure(
            days.GetValueOrDefault(period.Today),
            Whole(Sum(days.Where(d => d.Key >= period.WeekDay).Select(d => d.Value))),
            Whole(Sum(days.Values)),
            [.. days.Select(d => new UsageDay(d.Key, Whole(d.Value)))],
            [.. stretches.Where(s => s.DeviceName is not null)
                .GroupBy(s => s.DeviceName!, StringComparer.Ordinal)
                .Select(g => new UsedDevice(module, g.Key, g.Max(s => s.To)))],
            stretches.Count > 0 ? stretches.Max(s => s.To) : null);
    }

    private bool IsMeasured(string module) => sources.Any(s => s.ModulePermission == module);

    private static DateTimeOffset? Latest(DateTimeOffset? one, DateTimeOffset? other) => one is null || other > one ? other ?? one : one;

    private async Task<IReadOnlyList<UsageStretch>> ReadAsync(
        Guid userId, string module, DateTimeOffset since, DateTimeOffset now, IReadOnlyCollection<Guid>? things,
        CancellationToken cancellationToken)
    {
        var stretches = new List<UsageStretch>();
        foreach (var source in sources.Where(s => s.ModulePermission == module))
        {
            stretches.AddRange(await source.ReadAsync(userId, since, now.AddTicks(1), things, cancellationToken));
        }

        return stretches;
    }

    private static int Whole(TimeSpan value) => (int)value.TotalMinutes;

    private static TimeSpan Sum(IEnumerable<TimeSpan> values) => values.Aggregate(TimeSpan.Zero, (a, b) => a + b);

    private static UsageDayLimit ToView(DayUsageRule rule) => new(
        UsageLimitRules.NameOf(rule.Day), rule.Minutes, [.. rule.Hours.Select(h => new UsageHours(Clock(h.From), Clock(h.To)))]);

    private static string Clock(int minute) => string.Create(CultureInfo.InvariantCulture, $"{minute / 60:00}:{minute % 60:00}");
}
