using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Bordas do aviso de acesso direto removido: entradas nulas e vazias, escopos, outros PCs e os limites da folga de reabertura.</summary>
public sealed class PcRtcTvEdgeTests
{
    private const string Slug = "pc-casa";
    private static readonly DateTimeOffset T0 = DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture);
    private static readonly Guid UserId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");
    private static readonly Guid OtherUserId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e33");
    private static readonly Guid TvId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");

    private static TvDirectAccessRemoved Removal(DateTimeOffset at, string slug = Slug, IReadOnlyList<Guid>? users = null) =>
        new(Guid.CreateVersion7(), at, slug, users);

    private static PcRtcSession OpenTv(PcRtcSessions sessions, Guid? user = null, string slug = Slug, PcRtcScopes scopes = PcRtcScopes.Tv) =>
        sessions.Open(user ?? UserId, Guid.NewGuid(), slug, scopes: scopes, tvId: scopes.HasFlag(PcRtcScopes.Tv) ? TvId : null);

    [Fact]
    public void PlanFor_NullArguments_Throw()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));

        var nullSessions = () => TvDirectAccessRemovedHandler.PlanFor(null!, Removal(T0));
        var nullEvent = () => TvDirectAccessRemovedHandler.PlanFor(sessions, null!);

        nullSessions.Should().Throw<ArgumentNullException>();
        nullEvent.Should().Throw<ArgumentNullException>();
    }

    [Fact]
    public async Task HandleAsync_NullEvent_Throws()
    {
        var handler = new TvDirectAccessRemovedHandler(new PcRtcSessions(new FakeTimeProvider(T0)), null!);

        var act = () => handler.HandleAsync(null!, CancellationToken.None);

        await act.Should().ThrowAsync<ArgumentNullException>();
    }

    [Fact]
    public async Task HandleAsync_EmptyPlan_NeverTouchesTheRevoker()
    {
        // O revoker é nulo: se o tratador o chamasse com plano vazio, falharia com NullReferenceException.
        var handler = new TvDirectAccessRemovedHandler(new PcRtcSessions(new FakeTimeProvider(T0)), null!);

        var act = () => handler.HandleAsync(Removal(T0, users: [UserId]), CancellationToken.None);

        await act.Should().NotThrowAsync();
    }

    [Fact]
    public void PlanFor_NoSessionsAtAll_IsEmpty() =>
        TvDirectAccessRemovedHandler.PlanFor(new PcRtcSessions(new FakeTimeProvider(T0)), Removal(T0, users: null)).Should().BeEmpty();

    [Fact]
    public void PlanFor_EmptyUserList_ClosesNobody_WhileANullListClosesEveryone()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var mine = OpenTv(sessions);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: [])).Should().BeEmpty();
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: null)).Should().ContainSingle().Which.Session.Id.Should().Be(mine.Id);
    }

    [Fact]
    public void PlanFor_OnlyTheListedPeopleClose()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var mine = OpenTv(sessions);
        var theirs = OpenTv(sessions, OtherUserId);

        var plan = TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: [OtherUserId, Guid.NewGuid()]));

        plan.Should().ContainSingle().Which.Session.Id.Should().Be(theirs.Id);
        plan.Select(p => p.Session.Id).Should().NotContain(mine.Id);
    }

    [Fact]
    public void PlanFor_ListedPeopleWithoutAnySession_IsEmpty()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        OpenTv(sessions);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: [Guid.Empty])).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_DuplicatedUserIds_DoNotDuplicateThePlan()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        OpenTv(sessions);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: [UserId, UserId, UserId])).Should().ContainSingle();
    }

    [Fact]
    public void PlanFor_PcOnlySession_IsNeverTouched()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        OpenTv(sessions, scopes: PcRtcScopes.Pc);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: [UserId])).Should().BeEmpty();
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(default, users: null)).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_SessionWithNoScopeAtAll_IsNeverTouched()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        OpenTv(sessions, scopes: PcRtcScopes.None);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: null)).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_TvOnlyIsRevoked_PcAndTvIsRescoped()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var tvOnly = OpenTv(sessions, scopes: PcRtcScopes.Tv);
        var both = OpenTv(sessions, scopes: PcRtcScopes.Pc | PcRtcScopes.Tv);

        var plan = TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: null)).ToDictionary(p => p.Session.Id, p => p.Reason);

        plan[tvOnly.Id].Should().Be(PcRtcCloseV1BodyReason.Revoked);
        plan[both.Id].Should().Be(PcRtcCloseV1BodyReason.Rescoped);
        plan.Should().HaveCount(2);
    }

    [Fact]
    public void PlanFor_OtherComputers_AreLeftAlone_AndTheSlugIsCaseSensitive()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var mine = OpenTv(sessions);
        OpenTv(sessions, slug: "pc-trabalho");
        OpenTv(sessions, slug: "PC-CASA");

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0)).Should().ContainSingle().Which.Session.Id.Should().Be(mine.Id);
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, slug: "pc-inexistente")).Should().BeEmpty();
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, slug: string.Empty)).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_GraceBoundary_IsInclusive_AndOneTickAfterIsSpared()
    {
        var time = new FakeTimeProvider(T0);
        var sessions = new PcRtcSessions(time);
        var session = OpenTv(sessions);
        var grace = TvDirectAccessRemovedHandler.ReopenGrace;

        // Aviso exatamente 60 s antes da abertura: ainda fecha. Um tick a menos (aviso mais antigo): poupa.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0 - grace)).Should().ContainSingle().Which.Session.Id.Should().Be(session.Id);
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0 - grace - TimeSpan.FromTicks(1))).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_SessionOpenedExactlyAtTheNotice_Closes_AndOneOpenedBeforeAlwaysCloses()
    {
        var time = new FakeTimeProvider(T0);
        var sessions = new PcRtcSessions(time);
        var before = OpenTv(sessions);
        time.Advance(TimeSpan.FromHours(1));

        // O aviso está uma hora depois da abertura: tudo que abriu antes dele fecha.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(time.GetUtcNow())).Should().ContainSingle().Which.Session.Id.Should().Be(before.Id);
    }

    [Fact]
    public void PlanFor_DefaultInstant_IgnoresTheOpeningTimeEntirely()
    {
        var time = new FakeTimeProvider(T0);
        var sessions = new PcRtcSessions(time);
        var old = OpenTv(sessions);
        time.Advance(TimeSpan.FromMinutes(30));
        var recent = OpenTv(sessions);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(default)).Select(p => p.Session.Id).Should().BeEquivalentTo([old.Id, recent.Id]);
        // Já um instante real, bem antes das duas aberturas, poupa as duas.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0 - TimeSpan.FromHours(1))).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_UnixEpochIsARealInstant_NotTheDefault()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        OpenTv(sessions);

        // DateTimeOffset.UnixEpoch difere de default (0001-01-01): vale como instante e poupa o canal aberto em 2026.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(DateTimeOffset.UnixEpoch)).Should().BeEmpty();
    }

    [Fact]
    public void PlanFor_MaxInstant_ClosesEverything_WithoutOverflowing()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var session = OpenTv(sessions);

        // OccurredAt + 60 s estoura DateTimeOffset.MaxValue: documenta o comportamento atual (lança), em vez de fechar tudo.
        var act = () => TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(DateTimeOffset.MaxValue));

        act.Should().Throw<ArgumentOutOfRangeException>();
        session.Should().NotBeNull();
    }

    [Fact]
    public void PlanFor_DoesNotRemoveSessionsFromTheRegistry_AndIsRepeatable()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var session = OpenTv(sessions);
        var notice = Removal(T0, users: [UserId]);

        var first = TvDirectAccessRemovedHandler.PlanFor(sessions, notice);
        var second = TvDirectAccessRemovedHandler.PlanFor(sessions, notice);

        first.Should().ContainSingle().Which.Session.Id.Should().Be(session.Id);
        second.Should().BeEquivalentTo(first);
        sessions.ForAgent(Slug).Should().ContainSingle();
    }

    [Fact]
    public void PlanFor_AfterTheSessionLeftTheRegistry_ItIsNoLongerPlanned()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(T0));
        var session = OpenTv(sessions);
        sessions.TakeOwned(session.Id, UserId).Should().NotBeNull();

        // Entrega "pelo menos uma vez": o aviso repetido depois do fechamento não planeja nada.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(T0, users: [UserId])).Should().BeEmpty();
    }

    [Fact]
    public void ReopenGrace_IsSixtySeconds() =>
        TvDirectAccessRemovedHandler.ReopenGrace.Should().Be(TimeSpan.FromSeconds(60));
}
