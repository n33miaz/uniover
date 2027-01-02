using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsClaimEdgeTests
{
    // ---------- IsLiveAndClean / revocation marks ----------

    [Fact]
    public void IsLiveAndClean_IsFalseForAnotherPerson_ForAMarkedSession_AndWhileClosing()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.IsLiveAndClean(session.Id, Alice).Should().BeTrue();
        sessions.IsLiveAndClean(session.Id, Bruno).Should().BeFalse();

        sessions.ClaimOwned(session.Id, Alice).Should().NotBeNull();
        sessions.IsLiveAndClean(session.Id, Alice).Should().BeFalse("em fechamento");

        sessions.ReleaseClose(session.Id);
        sessions.IsLiveAndClean(session.Id, Alice).Should().BeFalse("a gravação falhou: marcada para revogação");
    }

    [Fact]
    public void MarkRevokePending_OfAnUnknownIdOrAnotherAgent_ChangesNothing_AndAnullAgentMarksAny()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.MarkRevokePending(Guid.NewGuid());
        sessions.MarkRevokePending(session.Id, "outro-pc");
        sessions.MarkRevokePending(session.Id, "PC-CASA");
        sessions.RevokePendingForAgent("pc-casa").Should().BeEmpty();

        sessions.MarkRevokePending(session.Id);
        sessions.RevokePendingForAgent("pc-casa").Should().ContainSingle().Which.Id.Should().Be(session.Id);
        sessions.RevokePendingForAgent("outro-pc").Should().BeEmpty();
    }

    [Fact]
    public void MarkRevokePending_IsIdempotent_AndAMarkedSessionIsStillListedForItsAgent()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.MarkRevokePending(session.Id, "pc-casa");
        sessions.MarkRevokePending(session.Id, "pc-casa");

        sessions.RevokePendingForAgent("pc-casa").Should().ContainSingle();
        sessions.ForAgent("pc-casa").Should().ContainSingle().Which.RevokePending.Should().BeTrue();
    }

    [Fact]
    public void RevokePendingForAgent_DoesNotListASessionThatIsBeingClosed()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.MarkRevokePending(session.Id);
        sessions.ClaimForAgent("pc-casa", session.Id).Should().NotBeNull();

        sessions.RevokePendingForAgent("pc-casa").Should().BeEmpty();
        sessions.ForAgent("pc-casa").Should().BeEmpty();
    }

    // ---------- Claim / complete / release ----------

    [Fact]
    public void ClaimOwned_OnlyOneCallerWins_AndAnotherPersonNeverClaims()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.ClaimOwned(session.Id, Bruno).Should().BeNull();
        sessions.ClaimOwned(session.Id, Alice).Should().Be(session);
        sessions.ClaimOwned(session.Id, Alice).Should().BeNull();
        sessions.ClaimForAgent("pc-casa", session.Id).Should().BeNull("já reservada");
        sessions.TakeOwned(session.Id, Alice).Should().BeNull();
        sessions.TakeForAgent("pc-casa", session.Id).Should().BeNull();
        sessions.Get(session.Id, Alice, negotiating: false).Should().BeNull();
    }

    [Fact]
    public void ClaimForAgent_OnlyTheOwningAgentClaims_AndTheSlugIsCaseSensitive()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.ClaimForAgent("outro-pc", session.Id).Should().BeNull();
        sessions.ClaimForAgent("PC-CASA", session.Id).Should().BeNull();
        sessions.ClaimForAgent("pc-casa", session.Id).Should().Be(session);
    }

    [Fact]
    public void AClaimedSession_IsInvisibleToTheRestOfTheRegistry_ButNotPrunedByTheClaim()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.ClaimOwned(session.Id, Alice).Should().NotBeNull();

        sessions.ForAgent("pc-casa").Should().BeEmpty();
        sessions.FindWhere(Alice, _ => true).Should().BeEmpty();
        sessions.HasLiveSessionOfAnother("pc-casa", Bruno).Should().BeFalse();
        sessions.TakeAllForAgent("pc-casa").Should().BeEmpty();

        // Sem a reserva por perto, um novo canal do mesmo PC não vê nada a substituir.
        sessions.TryOpen(Bruno, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous).Should().NotBeNull();
        previous.Should().BeEmpty();
    }

    [Fact]
    public void CompleteClose_RemovesTheSession_LeavesATombstone_AndKeepsTheUsageWindowOpen()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        time.Advance(TimeSpan.FromSeconds(20));
        var claimed = sessions.ClaimOwned(session.Id, Alice)!;

        sessions.CompleteClose(claimed);

        sessions.Get(session.Id, Alice, negotiating: false).Should().BeNull();
        sessions.Restore(session).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
        sessions.AcceptsUsage(session.Id, Alice).Should().BeTrue();
        sessions.RecordUsage(session.Id, Alice, 20).Should().Be(("pc-casa", 20));
    }

    [Fact]
    public void CompleteClose_RejectsANullSession_AndTwiceForTheSameSessionIsHarmless()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        var act = () => sessions.CompleteClose(null!);
        act.Should().Throw<ArgumentNullException>();

        var claimed = sessions.ClaimOwned(session.Id, Alice)!;
        sessions.CompleteClose(claimed);
        var again = () => sessions.CompleteClose(claimed);
        again.Should().NotThrow();
        sessions.Get(session.Id, Alice, negotiating: false).Should().BeNull();
    }

    [Fact]
    public void ReleaseClose_OfAnUnknownSession_OrOneNotBeingClosed_DoesNotThrow_AndMarksTheLatter()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        var unknown = () => sessions.ReleaseClose(Guid.NewGuid());
        unknown.Should().NotThrow();
        sessions.RevokePendingForAgent("pc-casa").Should().BeEmpty();

        sessions.ReleaseClose(session.Id);
        sessions.RevokePendingForAgent("pc-casa").Should().ContainSingle();
    }

    [Fact]
    public void ReleaseClose_ReturnsTheSessionToTheRegistry_MarkedForRevocation_AndItCanBeClaimedAgain()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.ClaimOwned(session.Id, Alice).Should().NotBeNull();

        sessions.ReleaseClose(session.Id);

        sessions.Get(session.Id, Alice, negotiating: false)!.RevokePending.Should().BeTrue();
        sessions.ClaimOwned(session.Id, Alice)!.RevokePending.Should().BeTrue();
    }
}
