using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

/// <summary>The arithmetic of the choices, with real time zones and their changes of the clock.</summary>
public sealed class FamilyLengthsTests
{
    private static readonly TimeZoneInfo Utc = TimeZoneInfo.Utc;

    private static DateTimeOffset At(string instant) => DateTimeOffset.Parse(instant, System.Globalization.CultureInfo.InvariantCulture);

    private static TimeZoneInfo Zone(string name) => TimeZoneInfo.FindSystemTimeZoneById(name);

    [Theory]
    [InlineData("hours:1", true)]
    [InlineData("hours:12", true)]
    [InlineData("day", true)]
    [InlineData("weekend", true)]
    [InlineData("week", true)]
    [InlineData("month", true)]
    [InlineData("forever", true)]
    [InlineData("date:2026-12-30", true)]
    [InlineData("date:2027-12-30", true)]
    [InlineData("date:2026-12-29", false)]
    [InlineData("date:2027-12-31", false)]
    [InlineData("date:30/12/2026", false)]
    [InlineData("hours:0", false)]
    [InlineData("hours:13", false)]
    [InlineData("hours:-1", false)]
    [InlineData("hours:", false)]
    [InlineData("hours", false)]
    [InlineData("Day", false)]
    [InlineData("2027-01-01T00:00:00Z", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void OnlyTheListOfChoices_IsAccepted(string? choice, bool valid) =>
        FamilyLengths.TryParse(choice, At("2026-12-30T12:00:00Z"), Utc, out _).Should().Be(valid);

    [Fact]
    public void AChosenDay_IsCountedInTheZoneOfTheHolder()
    {
        var now = At("2026-12-30T20:00:00Z");

        FamilyLengths.TryParse("date:2026-12-30", now, Zone("Asia/Tokyo"), out _).Should().BeFalse("there it is already the next day");
        FamilyLengths.End("date:2026-12-31", now, Zone("Asia/Tokyo")).Should().Be(At("2026-12-31T15:00:00Z"));
    }

    [Theory]
    [InlineData("hours:3", "2026-12-30T15:00:00Z")]
    [InlineData("day", "2026-12-31T12:00:00Z")]
    [InlineData("week", "2027-01-06T12:00:00Z")]
    [InlineData("month", "2027-01-30T12:00:00Z")]
    [InlineData("weekend", "2027-01-04T00:00:00Z")]
    [InlineData("date:2027-01-01", "2027-01-02T00:00:00Z")]
    [InlineData(null, null)]
    public void End_IsCountedFromNow(string? stored, string? expected) =>
        FamilyLengths.End(stored, At("2026-12-30T12:00:00Z"), Utc).Should().Be(expected is null ? null : At(expected));

    [Theory]
    [InlineData("2027-03-26T12:00:00Z", "2027-03-28T22:00:00Z")] // the clock goes ahead on that Sunday
    [InlineData("2027-10-29T12:00:00Z", "2027-10-31T23:00:00Z")] // and back on this one
    [InlineData("2027-03-28T21:59:59Z", "2027-03-28T22:00:00Z")]
    [InlineData("2027-03-28T22:00:00Z", "2027-04-04T22:00:00Z")]
    public void AWeekend_EndsAtTheLocalMidnight_AlsoAcrossAChangeOfTheClock(string now, string expected) =>
        FamilyLengths.End("weekend", At(now), Zone("Europe/Madrid")).Should().Be(At(expected));

    [Fact]
    public void ADayAndAWeek_AreFixedLengths_AlsoAcrossAChangeOfTheClock()
    {
        var now = At("2027-03-27T12:00:00Z");

        FamilyLengths.End("day", now, Zone("Europe/Madrid")).Should().Be(now.AddHours(24));
        FamilyLengths.End("week", now, Zone("Europe/Madrid")).Should().Be(now.AddHours(168));
    }

    [Theory]
    [InlineData("hours:3", "2026-12-30T13:00:00Z", "2026-12-30T16:00:00Z")]
    [InlineData("hours:3", "2026-12-30T17:00:00Z", "2026-12-30T18:00:00Z")]
    [InlineData("day", "2026-12-30T11:00:00Z", "2026-12-31T12:00:00Z")]
    [InlineData("day", "2027-01-01T12:00:00Z", "2027-01-01T12:00:00Z")]
    [InlineData("weekend", "2027-01-04T00:00:00Z", "2027-01-11T00:00:00Z")]
    [InlineData("weekend", "2027-01-11T00:00:00Z", "2027-01-11T00:00:00Z")]
    [InlineData("month", "2027-01-15T12:00:00Z", "2027-02-15T12:00:00Z")]
    [InlineData("date:2026-12-30", "2026-12-31T00:00:00Z", "2027-01-01T00:00:00Z")]
    public void Extend_CountsFromTheLaterOfNowAndTheEnd_UpToTwoLengthsFromNow(string stored, string until, string expected) =>
        FamilyLengths.Extend(stored, At(until), At("2026-12-30T12:00:00Z"), Utc).Should().Be(At(expected));

    [Fact]
    public void Reach_IsWhatNeedsNoOtherConfirmation()
    {
        var now = At("2026-12-30T12:00:00Z");

        FamilyLengths.Reach(null, null, now, Utc).Should().Be(DateTimeOffset.MaxValue);
        FamilyLengths.Reach("day", now.AddDays(1), now, Utc).Should().Be(now.AddDays(2));
        FamilyLengths.Reach("date:2027-01-20", now.AddDays(22), now, Utc).Should().Be(now.AddDays(22));
    }
}
