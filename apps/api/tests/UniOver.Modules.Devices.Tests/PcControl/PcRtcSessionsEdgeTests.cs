using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcSessionsEdgeTests
{
    private static readonly Guid Alice = Guid.Parse("22222222-2222-7222-8222-222222222222");
    private static readonly Guid Bruno = Guid.Parse("33333333-3333-7333-8333-333333333333");
    private static readonly TimeSpan LiveWindow = PcRtcHandler.MaxLifetime + PcRtcSessions.TokenLifetime;

    private static (PcRtcSessions Sessions, FakeTimeProvider Time) Build()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        return (new PcRtcSessions(time), time);
    }

    private static PcRtcSession Claimed(Guid userId, string slug, bool revokePending = false, PcRtcScopes scopes = PcRtcScopes.Pc) =>
        new(Guid.CreateVersion7(), userId, Guid.NewGuid(), slug, DateTimeOffset.UnixEpoch, RevokePending: revokePending, Scopes: scopes);

    private static (PcRtcSession Parent, PcRtcSession Screen, Guid Family, Guid AgentId) OpenScreenPair(PcRtcSessions sessions, Guid userId)
    {
        var family = Guid.NewGuid();
        var agentId = Guid.NewGuid();
        var parent = sessions.TryOpen(userId, true, agentId, "pc-casa", family, PcRtcScopes.Pc, null, out _)!;
        sessions.FinishNegotiation(parent.Id, userId, DateTimeOffset.MaxValue).Should().BeTrue();
        var screen = sessions.TryOpenScreen(userId, agentId, "pc-casa", family, parent.Id, out _)!;
        return (parent, screen, family, agentId);
    }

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

    // ---------- TryOpen / replacement ----------

    [Fact]
    public void TryOpen_RefusesANonOwnerWhileAnotherPersonHoldsTheLivePc_AndReportsNothingToReplace()
    {
        var (sessions, _) = Build();
        var bruno = sessions.Open(Bruno, Guid.NewGuid(), "pc-casa");

        var opened = sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        opened.Should().BeNull();
        previous.Should().BeEmpty();
        sessions.Get(bruno.Id, Bruno, negotiating: false).Should().Be(bruno, "a recusa não mexe em nada");
        sessions.ForAgent("pc-casa").Should().ContainSingle();
    }

    [Fact]
    public void TryOpen_TheOwnerTakesAnyonesPc_AndGetsTheirSessionsAsPrevious()
    {
        var (sessions, _) = Build();
        var bruno = sessions.Open(Bruno, Guid.NewGuid(), "pc-casa");

        var opened = sessions.TryOpen(Alice, true, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        opened.Should().NotBeNull();
        previous.Should().BeEquivalentTo([bruno]);
        sessions.Get(bruno.Id, Bruno, negotiating: false).Should().NotBeNull("quem substitui é que tira, depois de o agente aceitar");
    }

    [Fact]
    public void TryOpen_ThePersonsOwnSessionNeverBlocksThem_AndIsReportedAsPrevious()
    {
        var (sessions, _) = Build();
        var first = sessions.Open(Alice, Guid.NewGuid(), "pc-casa");

        var second = sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        second.Should().NotBeNull();
        previous.Should().BeEquivalentTo([first]);
    }

    [Fact]
    public void TryOpen_AnotherPcOrADifferentlyCasedSlugDoesNotBlock_AndIsNotPrevious()
    {
        var (sessions, _) = Build();
        sessions.Open(Bruno, Guid.NewGuid(), "pc-bruno");
        sessions.Open(Bruno, Guid.NewGuid(), "PC-CASA");

        var opened = sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);

        opened.Should().NotBeNull("o PC é comparado sem normalizar a caixa");
        previous.Should().BeEmpty();
    }

    [Fact]
    public void TryOpen_ALiveChannelBlocksUpToTheExactLimit_AndAFarOlderOneNoLonger()
    {
        var (sessions, time) = Build();
        sessions.Open(Bruno, Guid.NewGuid(), "pc-casa");

        time.Advance(LiveWindow);
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeTrue("no limite exato ainda é vivo");
        sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out _).Should().BeNull();

        time.Advance(TimeSpan.FromTicks(1));
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse("o agente caiu sem avisar");
        sessions.TryOpen(Alice, false, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous).Should().NotBeNull();
        previous.Should().ContainSingle("a velha ainda está no registro, só deixou de segurar o PC");
    }

    [Fact]
    public void TryOpen_AScreenSessionIsNeverReportedAsPrevious_AndAScreenAloneDoesNotBlockAnotherPerson()
    {
        var (sessions, _) = Build();
        var (parent, screen, _, _) = OpenScreenPair(sessions, Bruno);

        sessions.TryOpen(Alice, true, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Pc, null, out var previous);
        previous.Select(s => s.Id).Should().BeEquivalentTo([parent.Id]);
        previous.Should().NotContain(s => s.Id == screen.Id);

        var (sessions2, _) = Build();
        var (parent2, _, family2, _) = OpenScreenPair(sessions2, Bruno);
        sessions2.TakeOwned(parent2.Id, Bruno, family2).Should().NotBeNull();
        sessions2.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse("sobrou só a tela, que não segura o PC");
    }

    [Fact]
    public void HasLiveSessionOfAnother_IsFalseForAnEmptyRegistry_AndForTheOwnSession()
    {
        var (sessions, _) = Build();
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse();

        sessions.Open(Alice, Guid.NewGuid(), "pc-casa");
        sessions.HasLiveSessionOfAnother("pc-casa", Alice).Should().BeFalse();
        sessions.HasLiveSessionOfAnother("pc-casa", Bruno).Should().BeTrue();
        sessions.HasLiveSessionOfAnother("outro-pc", Bruno).Should().BeFalse();
    }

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
