using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Identity.Tests.People;

public class UsageClockTests
{
    private static readonly TimeZoneInfo SaoPaulo = TimeZoneInfo.FindSystemTimeZoneById("America/Sao_Paulo");
    private static readonly TimeZoneInfo NewYork = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");
    private static readonly TimeSpan Window = TimeSpan.FromMinutes(5);
    private static readonly Guid Person = Guid.NewGuid();

    // A Wednesday, 15:00 in São Paulo.
    private static readonly DateTimeOffset Now = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);
    private static readonly DateOnly Today = new(2026, 12, 16);

    private static UsageStretch Action(DateTimeOffset at) => new(Person, at, at, 1, null);

    private static DayUsageRule Rule(DayOfWeek day, int? minutes, params (int From, int To)[] hours) =>
        new(day, minutes, [.. hours.Select(h => new HourRange(h.From * 60, h.To * 60))]);

    private static UsageVerdict Evaluate(IReadOnlyList<DayUsageRule> rules, int used = 0, int extra = 0, DateTimeOffset? now = null) =>
        UsageClock.Evaluate(rules, SaoPaulo, now ?? Now, TimeSpan.FromMinutes(used), extra);

    private static double Minutes(IReadOnlyDictionary<DateOnly, TimeSpan> days, DateOnly day) => days.GetValueOrDefault(day).TotalMinutes;

    [Fact]
    public void WhatOverlaps_CountsOnce_AndAPauseLongerThanTheWindowDoesNotCount()
    {
        var start = Now.AddHours(-2);
        var days = UsageClock.ByDay(
            [Action(start), Action(start.AddMinutes(3)), Action(start.AddMinutes(3)), Action(start.AddMinutes(40))], Window, Now, SaoPaulo);
        Minutes(days, Today).Should().Be(8 + 5);
    }

    [Fact]
    public void NothingCountsAfterNow_SoOneActionJustMadeIsWorthTheTimeThatPassed()
    {
        Minutes(UsageClock.ByDay([Action(Now)], Window, Now, SaoPaulo), Today).Should().Be(0);
        Minutes(UsageClock.ByDay([Action(Now)], Window, Now.AddMinutes(2), SaoPaulo), Today).Should().Be(2);
        Minutes(UsageClock.ByDay([Action(Now)], Window, Now.AddHours(1), SaoPaulo), Today).Should().Be(5);
    }

    [Fact]
    public void AStretchWithASum_IsWorthItsActions_AndNeverMoreThanItLasted()
    {
        var from = Now.AddHours(-3);
        Minutes(UsageClock.ByDay([new(Person, from, from.AddHours(2), 3, null)], Window, Now, SaoPaulo), Today).Should().Be(15);
        Minutes(UsageClock.ByDay([new(Person, from, from.AddMinutes(20), 1000, null)], Window, Now, SaoPaulo), Today).Should().Be(25);
        Minutes(UsageClock.ByDay([new(Person, from, from.AddMinutes(20), int.MaxValue, null)], Window, Now, SaoPaulo), Today).Should().Be(25);
    }

    [Fact]
    public void AUseAcrossMidnight_IsSplitAtTheMidnightOfTheAccount()
    {
        // 23:58 in São Paulo is already the next day in UTC.
        var late = new DateTimeOffset(2026, 12, 16, 2, 58, 0, TimeSpan.Zero);
        var days = UsageClock.ByDay([Action(late)], Window, Now, SaoPaulo);
        Minutes(days, Today.AddDays(-1)).Should().Be(2);
        Minutes(days, Today).Should().Be(3);
    }

    [Fact]
    public void ALocalTime_ThatTheClockSkipsOrRepeats_HasOneInstant()
    {
        // New York: 02:30 does not exist on 8 March 2026 and 01:30 happens twice on 1 November.
        UsageClock.At(new DateOnly(2026, 3, 8), 150, NewYork).Should().Be(new DateTimeOffset(2026, 3, 8, 7, 30, 0, TimeSpan.Zero));
        UsageClock.At(new DateOnly(2026, 11, 1), 90, NewYork).Should().Be(new DateTimeOffset(2026, 11, 1, 5, 30, 0, TimeSpan.Zero));
        UsageClock.At(new DateOnly(2026, 12, 31), 1440, NewYork).Should().Be(new DateTimeOffset(2027, 1, 1, 5, 0, 0, TimeSpan.Zero));
    }

    [Fact]
    public void ADayWithoutARule_HasNoLimit()
    {
        var verdict = Evaluate([Rule(DayOfWeek.Friday, 10)], used: 600);
        verdict.Should().Be(new UsageVerdict(null, null, null, null, null));
    }

    [Fact]
    public void TheMinutes_CloseWhenSpent_AndTheExtraOnesOpenAgain()
    {
        DayUsageRule[] rules = [Rule(DayOfWeek.Wednesday, 60), Rule(DayOfWeek.Thursday, 0), Rule(DayOfWeek.Friday, 30, (9, 12))];

        var open = Evaluate(rules, used: 50);
        (open.IsOpen, open.Left, open.ClosesAt, open.HoursEndAt).Should().Be((true, TimeSpan.FromMinutes(10), Now.AddMinutes(10), UsageClock.At(Today, 1440, SaoPaulo)));

        var closed = Evaluate(rules, used: 60);
        closed.Reason.Should().Be(UsageClosed.Minutes);
        closed.OpensAt.Should().Be(new DateTimeOffset(2026, 12, 18, 12, 0, 0, TimeSpan.Zero), "Thursday allows nothing and Friday starts at nine");

        Evaluate(rules, used: 60, extra: 5).ClosesAt.Should().Be(Now.AddMinutes(5));
    }

    [Fact]
    public void TheHours_CloseBetweenThem_AndTheMinutesNeverOpenThem()
    {
        DayUsageRule[] rules = [Rule(DayOfWeek.Wednesday, 60, (8, 12), (18, 20))];

        var between = Evaluate(rules, extra: 600);
        (between.Reason, between.OpensAt).Should().Be((UsageClosed.Hours, UsageClock.At(Today, 18 * 60, SaoPaulo)));

        var evening = Evaluate(rules, now: UsageClock.At(Today, 19 * 60, SaoPaulo));
        evening.ClosesAt.Should().Be(UsageClock.At(Today, 20 * 60, SaoPaulo));

        // The end is out: at 20:00 it is closed, until the next day that allows it.
        var night = Evaluate(rules, now: UsageClock.At(Today, 20 * 60, SaoPaulo));
        (night.Reason, night.OpensAt).Should().Be((UsageClosed.Hours, UsageClock.At(Today.AddDays(1), 0, SaoPaulo)));
    }

    [Fact]
    public void Midnight_ClosesOnlyWhenTheNextDayStartsClosed()
    {
        Evaluate([Rule(DayOfWeek.Wednesday, null, (14, 24)), Rule(DayOfWeek.Thursday, null, (0, 1))]).ClosesAt.Should().BeNull();
        Evaluate([Rule(DayOfWeek.Wednesday, null, (14, 24)), Rule(DayOfWeek.Thursday, 0)]).ClosesAt.Should().Be(UsageClock.At(Today, 1440, SaoPaulo));
    }

    [Fact]
    public void WhenNoDayAllowsIt_ThereIsNoInstantToOpen()
    {
        var never = Enum.GetValues<DayOfWeek>().Select(d => Rule(d, 0)).ToArray();
        Evaluate(never).Should().Be(new UsageVerdict(UsageClosed.Minutes, null, null, null, TimeSpan.Zero));

        // Only today allows it: it opens again in one week.
        never[(int)DayOfWeek.Wednesday] = Rule(DayOfWeek.Wednesday, 10);
        Evaluate(never, used: 10).OpensAt.Should().Be(UsageClock.At(Today.AddDays(7), 0, SaoPaulo));
    }

    [Fact]
    public void TheStoredDays_ComeBackAsTheyWere()
    {
        DayUsageRule[] rules = [Rule(DayOfWeek.Sunday, null, (8, 12), (18, 24)), Rule(DayOfWeek.Monday, 0)];
        UsageRules.Read(UsageRules.Write(rules)).Should().BeEquivalentTo(rules, o => o.WithStrictOrdering());
    }
}
