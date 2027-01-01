using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsLookupEdgeTests
{
    // ---------- Unknown ids and exact time boundaries ----------

    [Fact]
    public void UnknownSessionIds_AreNotFoundByAnyLookupOrClaim()
    {
        var (sessions, _) = Build();
        var unknown = Guid.NewGuid();

        sessions.Get(unknown, Alice, negotiating: false).Should().BeNull();
        sessions.Get(Guid.Empty, Alice, negotiating: true).Should().BeNull();
        sessions.TakeOwned(unknown, Alice).Should().BeNull();
        sessions.TakeForAgent("pc-casa", unknown).Should().BeNull();
        sessions.ClaimOwned(unknown, Alice).Should().BeNull();
        sessions.ClaimForAgent("pc-casa", unknown).Should().BeNull();
        sessions.IsLiveAndClean(unknown, Alice).Should().BeFalse();
        sessions.FinishNegotiation(unknown, Alice, DateTimeOffset.MaxValue).Should().BeFalse();
        sessions.AcceptsUsage(unknown, Alice).Should().BeFalse();
        sessions.RecordUsage(unknown, Alice, 10).Should().BeNull();
    }

    [Fact]
    public void TheNegotiationWindow_IsStillOpenAtTheExactTokenLifetime_AndClosedOneTickLater()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        time.Advance(PcRtcSessions.TokenLifetime);
        sessions.Get(session.Id, Alice, negotiating: true).Should().Be(session);

        time.Advance(TimeSpan.FromTicks(1));
        sessions.Get(session.Id, Alice, negotiating: true).Should().BeNull();
    }

    [Fact]
    public void ASessionIsPrunedOnlyStrictlyAfterTheMaxAge()
    {
        var (sessions, time) = Build();
        var old = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        time.Advance(PcRtcSessions.MaxAge);
        sessions.Open(Bruno, Guid.NewGuid(), "pc-bruno");
        sessions.Get(old.Id, Alice, negotiating: false).Should().NotBeNull("no limite exato ainda vale");

        time.Advance(TimeSpan.FromTicks(1));
        sessions.Open(Bruno, Guid.NewGuid(), "pc-bruno");
        sessions.Get(old.Id, Alice, negotiating: false).Should().BeNull();
    }

    [Fact]
    public void EachOpenedSessionGetsADistinctId_AndKeepsTheGivenData()
    {
        var (sessions, time) = Build();
        var family = Guid.NewGuid();
        var tv = Guid.NewGuid();
        var agent = Guid.NewGuid();

        var one = sessions.Open(Alice, agent, "pc-casa", family, PcRtcScopes.Pc | PcRtcScopes.Tv, tv);
        var two = sessions.Open(Alice, agent, "pc-casa");

        one.Id.Should().NotBe(two.Id);
        one.OpenedAt.Should().Be(time.GetUtcNow());
        one.SessionFamily.Should().Be(family);
        one.TvId.Should().Be(tv);
        one.Scopes.Should().Be(PcRtcScopes.Pc | PcRtcScopes.Tv);
        one.RevokePending.Should().BeFalse();
        one.NegotiatedUntil.Should().BeNull();
        two.Scopes.Should().Be(PcRtcScopes.Pc);
        two.TvId.Should().BeNull();
    }
}
