using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsUsageEdgeTests
{
    // ---------- Usage ----------

    [Fact]
    public void RecordUsage_NegativeOrZeroTotals_AddNothing_AndKeepTheSessionUsable()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        time.Advance(TimeSpan.FromSeconds(10));

        sessions.RecordUsage(session.Id, Alice, 0).Should().Be(("pc-casa", 0));
        sessions.RecordUsage(session.Id, Alice, -50).Should().Be(("pc-casa", 0));
        sessions.RecordUsage(session.Id, Alice, int.MinValue).Should().Be(("pc-casa", 0));
        sessions.RecordUsage(session.Id, Alice, 8).Should().Be(("pc-casa", 8));
    }

    [Fact]
    public void RecordUsage_AHugeTotal_IsCappedAtTheElapsedTimePlusSlack()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.RecordUsage(session.Id, Alice, int.MaxValue).Should().Be(("pc-casa", 5), "no instante da abertura só vale a folga");
        sessions.RecordUsage(session.Id, Alice, int.MaxValue).Should().Be(("pc-casa", 0));

        time.Advance(TimeSpan.FromSeconds(10));
        sessions.RecordUsage(session.Id, Alice, int.MaxValue).Should().Be(("pc-casa", 10));
    }

    [Fact]
    public void RecordUsage_ATotalThatGoesDownNeverSubtracts()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        time.Advance(TimeSpan.FromSeconds(30));

        sessions.RecordUsage(session.Id, Alice, 30).Should().Be(("pc-casa", 30));
        sessions.RecordUsage(session.Id, Alice, 10).Should().Be(("pc-casa", 0));
        sessions.RecordUsage(session.Id, Alice, 31).Should().Be(("pc-casa", 1));
    }

    [Fact]
    public void RecordUsage_ASubSecondRemainderIsRoundedUpInTheCeiling()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        time.Advance(TimeSpan.FromMilliseconds(10_001));

        // 10,001 s + 5 s de folga = 15,001 s: o teto arredonda para 16.
        sessions.RecordUsage(session.Id, Alice, 100).Should().Be(("pc-casa", 16));
    }

    [Fact]
    public void RecordUsage_IsNullForAScreenSession_EvenBeforeAndAfterItCloses()
    {
        var (sessions, _) = Build();
        var (_, screen, family, _) = OpenScreenPair(sessions, Alice);

        sessions.AcceptsUsage(screen.Id, Alice).Should().BeFalse();
        sessions.RecordUsage(screen.Id, Alice, 5).Should().BeNull();

        sessions.TakeOwned(screen.Id, Alice, family).Should().NotBeNull();
        sessions.AcceptsUsage(screen.Id, Alice).Should().BeFalse("a tela não guarda memória de uso");
        sessions.RecordUsage(screen.Id, Alice, 5).Should().BeNull();
    }

    [Fact]
    public void RecordUsage_TheLiveLimitIsInclusive_AndOnePastItIsRefused()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        time.Advance(LiveWindow);
        sessions.AcceptsUsage(session.Id, Alice).Should().BeTrue();

        time.Advance(TimeSpan.FromTicks(1));
        sessions.AcceptsUsage(session.Id, Alice).Should().BeFalse();
        sessions.RecordUsage(session.Id, Alice, 1).Should().BeNull();
    }

    [Fact]
    public void RecordUsage_AfterClose_AnotherPersonIsRefused_AndTheClosedMemoryEndsExactlyAtTheLimit()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        time.Advance(TimeSpan.FromSeconds(30));
        sessions.TakeForAgent("pc-casa", session.Id).Should().NotBeNull();

        sessions.RecordUsage(session.Id, Bruno, 10).Should().BeNull();

        time.Advance(PcRtcSessions.ClosedUsageMemory - TimeSpan.FromTicks(1));
        sessions.AcceptsUsage(session.Id, Alice).Should().BeTrue();
        time.Advance(TimeSpan.FromTicks(1));
        sessions.AcceptsUsage(session.Id, Alice).Should().BeFalse();
    }

    [Fact]
    public void RecordUsage_TheAcceptedTotalSurvivesTheClose_SoTheFinalReportDoesNotCountTwice()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        time.Advance(TimeSpan.FromSeconds(40));
        sessions.RecordUsage(session.Id, Alice, 40).Should().Be(("pc-casa", 40));

        sessions.TakeOwned(session.Id, Alice).Should().NotBeNull();
        time.Advance(TimeSpan.FromSeconds(10));

        sessions.RecordUsage(session.Id, Alice, 40).Should().Be(("pc-casa", 0));
        sessions.RecordUsage(session.Id, Alice, 50).Should().Be(("pc-casa", 10));
    }

    [Fact]
    public void RecordUsage_AClosedSessionIsCappedByItsOriginalOpeningTime()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.TakeOwned(session.Id, Alice).Should().NotBeNull();

        time.Advance(TimeSpan.FromSeconds(60));
        sessions.RecordUsage(session.Id, Alice, 3_600).Should().Be(("pc-casa", 65));
    }

    [Fact]
    public void TheUsageLimits_AreTheDocumentedOnes()
    {
        PcRtcSessions.MaxUsageTotalSeconds.Should().Be(3_600);
        PcRtcSessions.UsageSlack.Should().Be(TimeSpan.FromSeconds(5));
        PcRtcSessions.TokenLifetime.Should().Be(TimeSpan.FromSeconds(30));
        PcRtcSessions.MaxAge.Should().Be(TimeSpan.FromHours(12));
        PcRtcSessions.ClosedTvMemory.Should().Be(TimeSpan.FromMinutes(5));
        PcRtcSessions.ClosedUsageMemory.Should().Be(TimeSpan.FromMinutes(2));
        PcRtcSessions.MaxTombstones.Should().Be(256);
    }
}
