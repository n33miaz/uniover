using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsClosedTvEdgeTests
{
    // ---------- TV totals ----------

    [Fact]
    public void ClaimClosedTv_OfASessionThatNeverCarriedTheTv_OrOfAnotherAgent_IsNull()
    {
        var (sessions, _) = Build();
        var pcOnly = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.TakeOwned(pcOnly.Id, Alice).Should().NotBeNull();

        sessions.ClaimClosedTv("pc-casa", pcOnly.Id).Should().BeNull();
        sessions.ClaimClosedTv("pc-casa", Guid.NewGuid()).Should().BeNull();

        var tv = sessions.Open(Alice, Guid.NewGuid(), "pc-casa", scopes: PcRtcScopes.Tv, tvId: Guid.NewGuid());
        sessions.TakeOwned(tv.Id, Alice).Should().NotBeNull();
        sessions.ClaimClosedTv("outro-pc", tv.Id).Should().BeNull();
    }

    [Fact]
    public void ClaimClosedTv_OnlyOneCallerWins_ReleaseLetsItBeClaimedAgain_CompleteConsumesIt()
    {
        var (sessions, _) = Build();
        var tv = sessions.Open(Alice, Guid.NewGuid(), "pc-casa", scopes: PcRtcScopes.Tv, tvId: Guid.NewGuid());
        sessions.TakeOwned(tv.Id, Alice).Should().NotBeNull();

        sessions.ClaimClosedTv("pc-casa", tv.Id).Should().Be(tv);
        sessions.ClaimClosedTv("pc-casa", tv.Id).Should().BeNull();

        sessions.ReleaseClosedTv(tv.Id);
        sessions.ClaimClosedTv("pc-casa", tv.Id).Should().Be(tv);

        sessions.CompleteClosedTv(tv.Id);
        sessions.ClaimClosedTv("pc-casa", tv.Id).Should().BeNull();
    }

    [Fact]
    public void TvTotalCalls_OnUnknownIds_DoNotThrow()
    {
        var (sessions, _) = Build();
        var act = () =>
        {
            sessions.CompleteClosedTv(Guid.NewGuid());
            sessions.ReleaseClosedTv(Guid.NewGuid());
        };

        act.Should().NotThrow();
    }

    [Fact]
    public void ClaimClosedTv_WorksWhileTheTvSessionIsStillBeingClosed()
    {
        var (sessions, _) = Build();
        var tv = sessions.Open(Alice, Guid.NewGuid(), "pc-casa", scopes: PcRtcScopes.Tv, tvId: Guid.NewGuid());
        sessions.ClaimOwned(tv.Id, Alice).Should().NotBeNull();

        sessions.ClaimClosedTv("pc-casa", tv.Id).Should().Be(tv);
    }
}
