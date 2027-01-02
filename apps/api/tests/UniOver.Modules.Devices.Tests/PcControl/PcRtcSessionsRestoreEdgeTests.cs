using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsRestoreEdgeTests
{
    // ---------- Restore ----------

    [Fact]
    public void Restore_RejectsANullClaim()
    {
        var (sessions, _) = Build();

        var act = () => sessions.Restore(null!);

        act.Should().Throw<ArgumentNullException>();
    }

    [Fact]
    public void Restore_AKnownSessionOfAnotherPersonOrAnotherPc_IsClosedAndTheRegistryKeepsTheOriginal()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        sessions.Restore(session with { UserId = Bruno }).Should().Be(new PcRtcRestore(PcRtcRestoreOutcome.Closed, null));
        sessions.Restore(session with { AgentSlug = "outro-pc" }).Should().Be(new PcRtcRestore(PcRtcRestoreOutcome.Closed, null));
        sessions.Restore(session with { AgentSlug = "PC-CASA" }).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
        sessions.Get(session.Id, Alice, negotiating: false).Should().Be(session);
    }

    [Fact]
    public void Restore_AKnownSessionKeepsTheRegistryCopy_NotTheClaimedOne()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa", Guid.NewGuid());

        var result = sessions.Restore(session with { SessionFamily = Guid.NewGuid(), Scopes = PcRtcScopes.Tv });

        result.Outcome.Should().Be(PcRtcRestoreOutcome.Known);
        result.Session.Should().Be(session);
    }

    [Fact]
    public void Restore_ASessionBeingClosed_IsNotKnown_AndOnceReleasedItIsMarkedForRevocation()
    {
        var (sessions, _) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.ClaimOwned(session.Id, Alice).Should().NotBeNull();

        sessions.Restore(session).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);

        sessions.ReleaseClose(session.Id);
        sessions.Restore(session).Outcome.Should().Be(PcRtcRestoreOutcome.Closed, "marcada para revogação");
    }

    [Fact]
    public void Restore_ASessionOfAnotherPersonOnAFreePc_IsRebuiltAsClaimed()
    {
        var (sessions, _) = Build();
        var claimed = Claimed(Alice, "pc-casa");

        var result = sessions.Restore(claimed);

        result.Should().Be(new PcRtcRestore(PcRtcRestoreOutcome.Restored, claimed with { Restored = true }));
        sessions.Get(claimed.Id, Alice, negotiating: false).Should().Be(claimed with { Restored = true });
    }

    [Fact]
    public void Restore_ALiveSessionOfAnyoneOnThePc_WinsOverTheClaim_ButAnotherPcDoesNot()
    {
        var (sessions, _) = Build();
        sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        var claimedHere = Claimed(Alice, "pc-casa");
        var claimedElsewhere = Claimed(Alice, "outro-pc");

        sessions.Restore(claimedHere).Should().Be(new PcRtcRestore(PcRtcRestoreOutcome.Replaced, null));
        sessions.Get(claimedHere.Id, Alice, negotiating: false).Should().BeNull();
        sessions.Restore(claimedElsewhere).Outcome.Should().Be(PcRtcRestoreOutcome.Restored);
    }

    [Fact]
    public void Restore_AScreenSessionOnThePc_DoesNotReplaceTheClaim_AndAClaimedScreenIsNotBlockedByNormalOnes()
    {
        var (sessions, _) = Build();
        var (_, screen, _, _) = OpenScreenPair(sessions, Alice);
        sessions.TakeAllForAgent("pc-casa");
        screen.Should().NotBeNull();

        var (sessions2, _) = Build();
        sessions2.Open(Alice, Guid.NewGuid(), "pc-casa");
        var claimedScreen = Claimed(Alice, "pc-casa", scopes: PcRtcScopes.Screen);

        sessions2.Restore(claimedScreen).Outcome.Should().Be(PcRtcRestoreOutcome.Replaced, "a regra olha só as sessões vivas não-tela");

        var (sessions3, _) = Build();
        var (_, _, _, _) = OpenScreenPair(sessions3, Alice);
        sessions3.TakeOwned(sessions3.ForAgent("pc-casa").Single(s => s.Scopes != PcRtcScopes.Screen).Id, Alice).Should().NotBeNull();
        sessions3.Restore(Claimed(Alice, "pc-casa")).Outcome.Should().Be(PcRtcRestoreOutcome.Restored, "só restou uma tela");
    }

    [Fact]
    public void Restore_TheTombstoneExpiresExactlyAtTheMemoryLimit()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.TakeOwned(session.Id, Alice).Should().NotBeNull();

        time.Advance(PcRtcSessions.TombstoneMemory - TimeSpan.FromTicks(1));
        sessions.Restore(session).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);

        time.Advance(TimeSpan.FromTicks(1));
        sessions.Restore(session).Outcome.Should().Be(PcRtcRestoreOutcome.Restored);
    }

    [Fact]
    public void TheTombstoneMemory_OutlivesTheMaximumChannelLife()
    {
        PcRtcSessions.TombstoneMemory.Should().Be(LiveWindow);
        PcRtcSessions.TombstoneMemory.Should().BeGreaterThan(PcRtcHandler.MaxLifetime);
    }

    [Fact]
    public void Restore_ASessionClosedByTheAgent_AndOneClosedInBulk_AreNeverResurrected()
    {
        var (sessions, _) = Build();
        var byAgent = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.TakeForAgent("pc-casa", byAgent.Id).Should().NotBeNull();
        var inBulk = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.TakeAllForAgent("pc-casa").Should().ContainSingle();

        sessions.Restore(byAgent).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
        sessions.Restore(inBulk).Outcome.Should().Be(PcRtcRestoreOutcome.Closed);
    }
}
