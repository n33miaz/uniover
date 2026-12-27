using AwesomeAssertions;
using UniOver.Modules.Devices.Features.Outages;

namespace UniOver.Modules.Devices.Tests.Outages;

public sealed class AgentOutagesScheduleTests
{
    private static readonly DateTimeOffset Start = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Limit = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan Reserve = TimeSpan.FromHours(6);

    private readonly AgentOutagesSchedule _schedule = new(Start, Reserve, Start);

    private static PresenceChange Dropped(DateTimeOffset? lastSignal) => new("pc-sala", Connected: false, lastSignal);

    private static PresenceChange Returned() => new("pc-sala", Connected: true, LastSignal: null);

    [Fact]
    public void ChecksAtOnceOnStartup_ThenOnlyAtTheReserve()
    {
        _schedule.IsDue(Start).Should().BeTrue();

        _schedule.Succeeded(new OutageCheck(null, Limit), Start);

        _schedule.IsDue(Start + Reserve - TimeSpan.FromTicks(1)).Should().BeFalse();
        _schedule.IsDue(Start + Reserve).Should().BeTrue();
    }

    [Fact]
    public void ADrop_IsDueAfterTheLimit_AndALaterDropDoesNotPostponeIt()
    {
        _schedule.Succeeded(new OutageCheck(null, Limit), Start);
        var due = Start.AddMinutes(1) + Limit + AgentOutageMonitor.DueSlack;

        _schedule.Apply(Dropped(Start.AddMinutes(1)), Start.AddMinutes(2));
        _schedule.Apply(Dropped(Start.AddMinutes(2)), Start.AddMinutes(2));

        _schedule.IsDue(due - TimeSpan.FromTicks(1)).Should().BeFalse();
        _schedule.IsDue(due).Should().BeTrue();
    }

    [Fact]
    public void ADropWithoutAKnownSignal_CountsFromNow()
    {
        _schedule.Succeeded(new OutageCheck(null, Limit), Start);
        var now = Start.AddMinutes(3);

        _schedule.Apply(Dropped(null), now);

        _schedule.IsDue(now + Limit).Should().BeFalse();
        _schedule.IsDue(now + Limit + AgentOutageMonitor.DueSlack).Should().BeTrue();
    }

    [Fact]
    public void AReturn_ChecksAtOnce()
    {
        _schedule.Succeeded(new OutageCheck(null, Limit), Start);

        _schedule.Apply(Returned(), Start);

        _schedule.IsDue(Start).Should().BeTrue();
    }

    [Fact]
    public void ADropBeforeTheLimitIsKnown_ChecksAtOnce()
    {
        _schedule.Failed(Start);
        _schedule.IsDue(Start).Should().BeFalse();

        _schedule.Apply(Dropped(Start), Start);

        _schedule.IsDue(Start).Should().BeTrue();
    }

    [Fact]
    public void AFailure_DropsTheDeadline_AndBacksOffUpToFifteenMinutes_UntilASuccess()
    {
        _schedule.Succeeded(new OutageCheck(Start.AddSeconds(5), Limit), Start);

        foreach (var seconds in new[] { 30, 60, 120, 240, 480, 900, 900, 900 })
        {
            _schedule.Failed(Start);
            var retry = Start.AddSeconds(seconds);
            _schedule.IsDue(retry - TimeSpan.FromTicks(1)).Should().BeFalse();
            _schedule.IsDue(retry).Should().BeTrue();
        }

        _schedule.Succeeded(new OutageCheck(null, Limit), Start);
        _schedule.Failed(Start);
        _schedule.IsDue(Start.AddSeconds(30)).Should().BeTrue();
    }

    [Fact]
    public void TheWait_IsTheNearestDeadline_CappedAtTheLongestSleep()
    {
        _schedule.Succeeded(new OutageCheck(Start.AddMinutes(2), Limit), Start);
        _schedule.WaitFrom(Start).Should().Be(AgentOutageWorker.MaxSleep);
        _schedule.WaitFrom(Start.AddSeconds(90)).Should().Be(TimeSpan.FromSeconds(30));

        _schedule.Succeeded(new OutageCheck(null, Limit), Start);
        _schedule.WaitFrom(Start + Reserve - TimeSpan.FromSeconds(20)).Should().Be(TimeSpan.FromSeconds(20));
    }
}
