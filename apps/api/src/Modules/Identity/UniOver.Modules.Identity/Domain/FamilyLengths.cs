using System.Globalization;

namespace UniOver.Modules.Identity.Domain;

/// <summary>
/// For how long someone is in a family. The client sends one of these choices and never an instant: <c>hours:1</c> to <c>hours:12</c>,
/// <c>day</c>, <c>weekend</c>, <c>week</c>, <c>month</c>, <c>date:2027-01-31</c> or <c>forever</c>, which is stored as null. Pure: the
/// clock and the time zone, which is the one of the holder, come from who calls.
/// </summary>
internal static class FamilyLengths
{
    public const string Forever = "forever";
    private const string Day = "day";
    private const string Weekend = "weekend";
    private const string Week = "week";
    private const string Month = "month";
    private const string Hours = "hours:";
    private const string Date = "date:";
    private const int MaxHours = 12;

    /// <param name="stored">The choice as it is stored.</param>
    public static bool TryParse(string? choice, DateTimeOffset now, TimeZoneInfo zone, out string? stored)
    {
        stored = choice == Forever ? null : choice;
        if (choice is Forever or Day or Weekend or Week or Month)
        {
            return true;
        }

        var today = UsageClock.DayOf(now, zone);
        return HoursOf(choice) is >= 1 and <= MaxHours || (DateOf(choice) is { } date && date >= today && date <= today.AddYears(1));
    }

    /// <summary>The weekend and a chosen day end at the same instant whenever the invite is accepted, and take the invite with them.</summary>
    public static bool HasFixedEnd(string? stored) => stored == Weekend || DateOf(stored) is not null;

    /// <summary>The first instant without the access of who starts now; null = no end.</summary>
    public static DateTimeOffset? End(string? stored, DateTimeOffset now, TimeZoneInfo zone) =>
        DateOf(stored) is { } date ? UsageClock.At(date, 24 * 60, zone) : Next(stored, now, zone);

    /// <summary>
    /// The end after repeating the choice once more, from the later of now and the present end, never beyond two lengths from now. A
    /// chosen day has the length of one day. Not later than <paramref name="until"/> when it is already as far as it goes.
    /// </summary>
    public static DateTimeOffset? Extend(string? stored, DateTimeOffset until, DateTimeOffset now, TimeZoneInfo zone) =>
        Next(stored, until > now ? until : now, zone) is { } next && Twice(stored, now, zone) is { } most ? Min(next, most) : null;

    /// <summary>How far an access goes without another confirmation: its end, or what extending it gives.</summary>
    public static DateTimeOffset Reach(string? stored, DateTimeOffset? until, DateTimeOffset now, TimeZoneInfo zone) =>
        until is not { } end ? DateTimeOffset.MaxValue
        : Twice(stored, now, zone) is { } most && most > end ? most
        : end;

    private static DateTimeOffset? Twice(string? stored, DateTimeOffset now, TimeZoneInfo zone) =>
        Next(stored, now, zone) is { } once ? Next(stored, once, zone) : null;

    private static DateTimeOffset? Next(string? stored, DateTimeOffset from, TimeZoneInfo zone) => stored switch
    {
        Day => from.AddDays(1),
        Week => from.AddDays(7),
        Month => from.AddMonths(1),
        Weekend => UsageClock.At(MondayAfter(UsageClock.DayOf(from, zone)), 0, zone),
        _ when HoursOf(stored) is { } hours => from.AddHours(hours),
        _ when DateOf(stored) is not null => UsageClock.At(UsageClock.DayOf(from, zone), 24 * 60, zone),
        _ => null,
    };

    private static DateOnly MondayAfter(DateOnly day) => day.AddDays(7 - (((int)day.DayOfWeek + 6) % 7));

    private static DateTimeOffset Min(DateTimeOffset a, DateTimeOffset b) => a < b ? a : b;

    private static int? HoursOf(string? choice) =>
        choice?.StartsWith(Hours, StringComparison.Ordinal) == true
        && int.TryParse(choice.AsSpan(Hours.Length), NumberStyles.None, CultureInfo.InvariantCulture, out var hours) ? hours : null;

    private static DateOnly? DateOf(string? choice) =>
        choice?.StartsWith(Date, StringComparison.Ordinal) == true
        && DateOnly.TryParseExact(choice.AsSpan(Date.Length), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            ? date : null;
}
