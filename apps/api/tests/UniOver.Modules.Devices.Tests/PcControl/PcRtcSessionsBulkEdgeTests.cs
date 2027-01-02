using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsBulkEdgeTests
{
    // ---------- Listings and bulk operations ----------

    [Fact]
    public void FindWhere_FiltersByPersonAndPredicate_WithoutRemoving()
    {
        var (sessions, _) = Build();
        var one = sessions.Open(Alice, Guid.NewGuid(), "pc-casa", Guid.NewGuid());
        sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.Open(Bruno, Guid.NewGuid(), "pc-casa", one.SessionFamily);

        sessions.FindWhere(Alice, s => s.SessionFamily == one.SessionFamily).Should().BeEquivalentTo([one]);
        sessions.FindWhere(Alice, _ => false).Should().BeEmpty();
        sessions.FindWhere(Guid.NewGuid(), _ => true).Should().BeEmpty();
        sessions.FindWhere(Alice, _ => true).Should().HaveCount(2);
        sessions.ForAgent("pc-casa").Should().HaveCount(3, "nada foi tirado");
    }

    [Fact]
    public void ForAgent_AndTakeAllForAgent_AreEmptyForAnUnknownPc_AndTakeAllIsRepeatable()
    {
        var (sessions, _) = Build();
        sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.ForAgent("outro-pc").Should().BeEmpty();
        sessions.TakeAllForAgent("outro-pc").Should().BeEmpty();
        sessions.TakeAllForAgent("pc-casa").Should().ContainSingle();
        sessions.TakeAllForAgent("pc-casa").Should().BeEmpty();
    }

    [Fact]
    public void TakeAllForAgent_AlsoTakesScreenSessions_AndLeavesTombstonesForAll()
    {
        var (sessions, _) = Build();
        var (parent, screen, _, _) = OpenScreenPair(sessions, Alice);

        sessions.TakeAllForAgent("pc-casa").Select(s => s.Id).Should().BeEquivalentTo([parent.Id, screen.Id]);

        sessions.Restore(parent).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
        sessions.Restore(screen).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
    }

    [Fact]
    public void TakeOwned_ASecondCallerAfterTheFirstGetsNothing_AndTheFamilyArgumentIsIgnoredWithoutScreen()
    {
        var (sessions, _) = Build();
        var tv = sessions.Open(Alice, Guid.NewGuid(), "pc-casa", Guid.NewGuid(), PcRtcScopes.Pc | PcRtcScopes.Tv, Guid.NewGuid());

        sessions.TakeOwned(tv.Id, Alice, Guid.NewGuid()).Should().Be(tv);
        sessions.TakeOwned(tv.Id, Alice).Should().BeNull();
    }

    [Fact]
    public void TakeOwned_AScreenWithoutAFamilyArgument_IsTakenByItsOwner()
    {
        var (sessions, _) = Build();
        var (_, screen, _, _) = OpenScreenPair(sessions, Alice);

        sessions.TakeOwned(screen.Id, Alice).Should().Be(screen);
    }

    [Fact]
    public void TombstonesAreBounded_AndTheOldestIsForgottenFirst_WhenManyChannelsClose()
    {
        var (sessions, time) = Build();
        var first = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.TakeOwned(first.Id, Alice).Should().NotBeNull();

        PcRtcSession last = first;
        for (var i = 0; i < PcRtcSessions.MaxTombstones; i++)
        {
            time.Advance(TimeSpan.FromMilliseconds(1));
            last = sessions.Open(Alice, Guid.NewGuid(), $"pc-{i}");
            sessions.TakeOwned(last.Id, Alice).Should().NotBeNull();
        }

        sessions.Restore(first).Outcome.Should().Be(PcRtcRestoreOutcome.Restored, "a lápide mais antiga saiu");
        sessions.Restore(last).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
    }
}
