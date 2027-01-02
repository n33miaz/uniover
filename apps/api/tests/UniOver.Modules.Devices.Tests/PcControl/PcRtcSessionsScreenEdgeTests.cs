using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;
using static UniOver.Modules.Devices.Tests.PcControl.PcRtcSessionsEdgeKit;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsScreenEdgeTests
{
    // ---------- Screen sessions ----------

    [Fact]
    public void TryOpenScreen_WithoutALoginFamily_IsRefused()
    {
        var (sessions, _) = Build();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(Alice, true, agentId, "pc-casa", null, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, Alice, DateTimeOffset.MaxValue).Should().BeTrue();

        sessions.TryOpenScreen(Alice, agentId, "pc-casa", null, parent.Id, out var previous).Should().BeNull();
        previous.Should().BeEmpty();
    }

    [Fact]
    public void TryOpenScreen_RefusesAnUnknownParent_AnUnnegotiatedOne_AndOneWhoseNegotiationEndedExactlyNow()
    {
        var (sessions, time) = Build();
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(Alice, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;

        sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, Guid.NewGuid(), out _).Should().BeNull("pai inexistente");
        sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, parent.Id, out _).Should().BeNull("negociação não concluída");

        sessions.FinishNegotiation(parent.Id, Alice, time.GetUtcNow()).Should().BeTrue();
        sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, parent.Id, out _).Should().BeNull("vale só estritamente depois de agora");
    }

    [Fact]
    public void TryOpenScreen_RefusesAParentOfAnotherPerson_AnotherAgent_AnotherFamily_OrWithoutThePcScope()
    {
        var (sessions, _) = Build();
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(Alice, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, Alice, DateTimeOffset.MaxValue).Should().BeTrue();

        sessions.TryOpenScreen(Bruno, agentId, "pc-casa", family, parent.Id, out _).Should().BeNull();
        sessions.TryOpenScreen(Alice, Guid.NewGuid(), "pc-casa", family, parent.Id, out _).Should().BeNull();
        sessions.TryOpenScreen(Alice, agentId, "pc-casa", Guid.NewGuid(), parent.Id, out _).Should().BeNull();

        var tvOnly = sessions.TryOpen(Alice, true, agentId, "pc-casa", family, PcRtcScopes.Tv, Guid.NewGuid(), out _)!;
        sessions.FinishNegotiation(tvOnly.Id, Alice, DateTimeOffset.MaxValue).Should().BeTrue();
        sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, tvOnly.Id, out _).Should().BeNull("o escopo pc é exigido do pai");
    }

    [Fact]
    public void TryOpenScreen_RefusesAParentMarkedForRevocation()
    {
        var (sessions, _) = Build();
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(Alice, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, Alice, DateTimeOffset.MaxValue).Should().BeTrue();
        sessions.MarkRevokePending(parent.Id);

        sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, parent.Id, out _).Should().BeNull();
    }

    [Fact]
    public void TryOpenScreen_AParentBeingClosedIsNotAValidParent()
    {
        var (sessions, _) = Build();
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(Alice, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, Alice, DateTimeOffset.MaxValue).Should().BeTrue();
        sessions.ClaimOwned(parent.Id, Alice).Should().NotBeNull();

        sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, parent.Id, out _).Should().BeNull();
    }

    [Fact]
    public void TryOpenScreen_ANewScreenReplacesOnlyTheScreensOfTheSameAgent()
    {
        var (sessions, _) = Build();
        var (parent, firstScreen, family, agentId) = OpenScreenPair(sessions, Alice);

        var second = sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, parent.Id, out var previous);

        second.Should().NotBeNull();
        second!.Scopes.Should().Be(PcRtcScopes.Screen);
        second.ParentSessionId.Should().Be(parent.Id);
        previous.Should().BeEquivalentTo([firstScreen], "o pai (canal normal) não é trocado por uma tela");
    }

    [Fact]
    public void AScreenSession_IsHiddenWhenItsParentIsGone_OrTheFamilyDiffers_OrItIsMarkedForRevocation()
    {
        var (sessions, _) = Build();
        var (_, screen, family, _) = OpenScreenPair(sessions, Alice);

        sessions.Get(screen.Id, Alice, negotiating: false, sessionFamily: family).Should().Be(screen);
        sessions.Get(screen.Id, Alice, negotiating: false, sessionFamily: null).Should().BeNull("sem a família não confere");
        sessions.Get(screen.Id, Alice, negotiating: false, sessionFamily: Guid.NewGuid()).Should().BeNull();

        sessions.MarkRevokePending(screen.Id);
        sessions.Get(screen.Id, Alice, negotiating: false, sessionFamily: family).Should().BeNull();

        var (sessions2, _) = Build();
        var (parent2, screen2, family2, _) = OpenScreenPair(sessions2, Alice);
        sessions2.TakeOwned(parent2.Id, Alice).Should().NotBeNull();
        sessions2.Get(screen2.Id, Alice, negotiating: false, sessionFamily: family2).Should().BeNull("sem o pai a tela não vale");
    }

    [Fact]
    public void AScreenSession_StopsBeingValidOnceTheParentNegotiationExpires()
    {
        var (sessions, time) = Build();
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(Alice, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, Alice, time.GetUtcNow() + TimeSpan.FromMinutes(1)).Should().BeTrue();
        var screen = sessions.TryOpenScreen(Alice, agentId, "pc-casa", family, parent.Id, out _)!;

        sessions.Get(screen.Id, Alice, negotiating: false, sessionFamily: family).Should().NotBeNull();
        time.Advance(TimeSpan.FromMinutes(1));
        sessions.Get(screen.Id, Alice, negotiating: false, sessionFamily: family).Should().BeNull();
    }

    [Fact]
    public void FinishNegotiation_IsRefusedForAnotherPerson_AndForASessionMarkedForRevocation_AndKeepsTheInstantOtherwise()
    {
        var (sessions, time) = Build();
        var session = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        var until = time.GetUtcNow() + TimeSpan.FromMinutes(2);

        sessions.FinishNegotiation(session.Id, Bruno, until).Should().BeFalse();
        sessions.Get(session.Id, Alice, negotiating: false)!.NegotiatedUntil.Should().BeNull();

        sessions.FinishNegotiation(session.Id, Alice, until).Should().BeTrue();
        sessions.Get(session.Id, Alice, negotiating: false)!.NegotiatedUntil.Should().Be(until);

        sessions.MarkRevokePending(session.Id);
        sessions.FinishNegotiation(session.Id, Alice, until + TimeSpan.FromMinutes(1)).Should().BeFalse();
        sessions.Get(session.Id, Alice, negotiating: false)!.NegotiatedUntil.Should().Be(until);
    }

    [Fact]
    public void FinishNegotiation_OfAScreenWhoseParentIsGone_IsRefused()
    {
        var (sessions, _) = Build();
        var (parent, screen, _, _) = OpenScreenPair(sessions, Alice);
        sessions.TakeOwned(parent.Id, Alice).Should().NotBeNull();

        sessions.FinishNegotiation(screen.Id, Alice, DateTimeOffset.MaxValue).Should().BeFalse();
    }
}
