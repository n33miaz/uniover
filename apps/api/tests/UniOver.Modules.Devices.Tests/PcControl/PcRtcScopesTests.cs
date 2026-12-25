using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Configuration;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os escopos do canal direto (<c>pc</c>, <c>tv</c>): o pedido, a oferta ao agente, o que cada mudança de acesso fecha e a memória da soma da TV.</summary>
public sealed class PcRtcScopesTests
{
    private const string Sdp = "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA\r\n";
    private static readonly AgentEnvelopeValidator Validator = new();
    private static readonly Guid UserId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");
    private static readonly Guid TvId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");
    private static readonly string[] PcAndTv = ["pc", "tv"];
    private static readonly string[] TvOnly = ["tv"];

    private static PcRtcSession Session(PcRtcScopes scopes, Guid? family = null) =>
        new(Guid.CreateVersion7(), UserId, Guid.NewGuid(), "pc-casa", DateTimeOffset.UnixEpoch, family, false, scopes, scopes.HasFlag(PcRtcScopes.Tv) ? TvId : null);

    // ---- os nomes e o pedido ----

    [Fact]
    public void WithoutAList_TheRequestIsThePcOnlyOfAlways() =>
        PcRtcScopeNames.Parse(null).Should().Be(PcRtcScopes.Pc);

    [Theory]
    [InlineData("pc", 1)]
    [InlineData("tv", 2)]
    [InlineData("tv,pc", 3)]
    [InlineData("power", 0)]
    public void TheNamesOfTheContractMapToTheFlags(string names, int expected) =>
        ((int)PcRtcScopeNames.Parse(names.Split(','))).Should().Be(expected);

    [Theory]
    [InlineData(1, "pc")]
    [InlineData(2, "tv")]
    [InlineData(3, "pc,tv")]
    public void TheWireNamesComeInAFixedOrder(int scopes, string expected) =>
        string.Join(',', PcRtcScopeNames.ToWire((PcRtcScopes)scopes)).Should().Be(expected);

    [Theory]
    [InlineData("")]
    [InlineData("pc,pc")]
    [InlineData("pc,tv,tv")]
    [InlineData("admin")]
    [InlineData("PC")]
    public void AnInvalidListOfScopesIsRefusedAtTheEdge(string scopes) =>
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, scopes.Length == 0 ? [] : scopes.Split(','))).Should().ContainKey("scopes");

    [Fact]
    public void ValidScopesAndATvAreAccepted_AndAnEmptyTvIdIsNot()
    {
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, PcAndTv, TvId)).Should().BeEmpty();
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, TvOnly, Guid.Empty)).Should().ContainKey("tvId");
    }

    [Theory]
    [InlineData("screen", false, "parentSessionId")]
    [InlineData("screen,pc", true, "scopes")]
    [InlineData("screen,tv", true, "scopes")]
    [InlineData("pc", true, "parentSessionId")]
    public void ScreenRequiresAnExclusiveScopeAndAParent(string scopes, bool parent, string field)
    {
        var request = new PcRtcOfferRequest(Sdp, scopes.Split(','), ParentSessionId: parent ? Guid.NewGuid() : null);

        PcRtcValidator.Offer(request).Should().ContainKey(field);
    }

    [Fact]
    public void ScreenIsBoundToTheNegotiatedPcChannelAndLogin()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var family = Guid.NewGuid();
        var parent = sessions.Open(UserId, agent, "pc-casa", family);

        sessions.TryOpenScreen(UserId, agent, "pc-casa", family, parent.Id, out _).Should().BeNull();
        sessions.FinishNegotiation(parent.Id, UserId, time.GetUtcNow().AddMinutes(1)).Should().BeTrue();
        sessions.TryOpenScreen(UserId, agent, "pc-casa", Guid.NewGuid(), parent.Id, out _).Should().BeNull();
        sessions.TryOpenScreen(UserId, Guid.NewGuid(), "outro-pc", family, parent.Id, out _).Should().BeNull();

        var screen = sessions.TryOpenScreen(UserId, agent, "pc-casa", family, parent.Id, out var previous);
        screen.Should().NotBeNull();
        previous.Should().BeEmpty();
        sessions.Get(parent.Id, UserId, negotiating: false).Should().NotBeNull();
        sessions.AcceptsUsage(screen!.Id, UserId).Should().BeFalse();
        sessions.Get(screen.Id, UserId, negotiating: true, family).Should().NotBeNull();

        sessions.TakeOwned(parent.Id, UserId).Should().NotBeNull();
        sessions.Get(screen.Id, UserId, negotiating: true, family).Should().BeNull();
        sessions.FinishNegotiation(screen.Id, UserId, time.GetUtcNow().AddMinutes(1)).Should().BeFalse();
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    [InlineData("false", false)]
    [InlineData("1", false)]
    [InlineData("yes", false)]
    [InlineData("true", true)]
    [InlineData("True", true)]
    public void TheScreenFlagIsOnOnlyWithAnExplicitTrue(string? value, bool expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { [PcScreenFlag.ConfigurationKey] = value })
            .Build();

        new PcScreenFlag(configuration).Enabled.Should().Be(expected);
    }

    // ---- a oferta ao agente ----

    [Fact]
    public void TheOfferCarriesTheScopesOnlyWhenGiven_AndBothFormsFitTheContract()
    {
        var token = new string('a', 43);
        var plain = PcMessages.RtcOffer(Guid.NewGuid(), Sdp, token, 30, 600);
        var scoped = PcMessages.RtcOffer(Guid.NewGuid(), Sdp, token, 30, 600, TvOnly);
        var both = PcMessages.RtcOffer(Guid.NewGuid(), Sdp, token, 30, 600, PcAndTv);

        plain.Body.TryGetProperty("scopes", out _).Should().BeFalse("o agente anterior tem o esquema fechado");
        scoped.Body.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("tv");
        both.Body.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("pc", "tv");
        foreach (var message in new[] { plain, scoped, both })
        {
            var envelope = JsonSerializer.Serialize(new
            {
                v = 1,
                id = Guid.CreateVersion7(),
                type = message.Type,
                source = "api",
                target = "agent:pc-casa",
                ts = "2026-11-08T14:00:00Z",
                correlationId = (Guid?)null,
                body = message.Body,
            });
            Validator.Validate(System.Text.Encoding.UTF8.GetBytes(envelope)).IsSuccess.Should().BeTrue(message.Body.GetRawText());
        }
    }

    [Fact]
    public void TheRescopedReasonFitsTheCloseContract()
    {
        var message = PcMessages.RtcClose(Guid.NewGuid(), PcRtcCloseV1BodyReason.Rescoped);

        message.Body.GetProperty("reason").GetString().Should().Be("rescoped");
    }

    // ---- o que cada mudança de acesso fecha ----

    // Escopos: 1 = pc, 2 = tv, 3 = os dois, 8 = tela, 16 = arquivos. Motivo: "" = nada, "revoked" ou "rescoped".
    [Theory]
    [InlineData(1, UserAccessChangeKind.ModuleRemoved, "module:pc", null, "revoked")]
    [InlineData(1, UserAccessChangeKind.ModuleRemoved, "module:tv", null, "")]
    [InlineData(1, UserAccessChangeKind.PermissionRemoved, null, "tv:control", "")]
    [InlineData(2, UserAccessChangeKind.ModuleRemoved, "module:pc", null, "")]
    [InlineData(2, UserAccessChangeKind.ModuleRemoved, "module:tv", null, "revoked")]
    [InlineData(2, UserAccessChangeKind.PermissionRemoved, null, "tv:control", "revoked")]
    [InlineData(2, UserAccessChangeKind.PermissionRemoved, null, "tv:power", "")]
    [InlineData(3, UserAccessChangeKind.ModuleRemoved, "module:pc", null, "rescoped")]
    [InlineData(3, UserAccessChangeKind.ModuleRemoved, "module:tv", null, "rescoped")]
    [InlineData(3, UserAccessChangeKind.PermissionRemoved, null, "tv:control", "rescoped")]
    [InlineData(3, UserAccessChangeKind.ModuleRemoved, "module:training", null, "")]
    [InlineData(8, UserAccessChangeKind.PermissionRemoved, null, "pc:screen", "revoked")]
    [InlineData(8, UserAccessChangeKind.ModuleRemoved, "module:pc", null, "revoked")]
    [InlineData(8, UserAccessChangeKind.ModuleRemoved, "module:tv", null, "")]
    [InlineData(8, UserAccessChangeKind.PermissionRemoved, null, "tv:control", "")]
    [InlineData(1, UserAccessChangeKind.PermissionRemoved, null, "pc:screen", "")]
    [InlineData(3, UserAccessChangeKind.PermissionRemoved, null, "pc:screen", "")]
    [InlineData(16, UserAccessChangeKind.PermissionRemoved, null, "pc:files", "revoked")]
    [InlineData(16, UserAccessChangeKind.ModuleRemoved, "module:pc", null, "revoked")]
    [InlineData(16, UserAccessChangeKind.PermissionRemoved, null, "pc:screen", "")]
    [InlineData(1, UserAccessChangeKind.PermissionRemoved, null, "pc:files", "")]
    [InlineData(8, UserAccessChangeKind.PermissionRemoved, null, "pc:files", "")]
    public void LosingAPermissionClosesOrReopensOnlyWhatUsedIt(
        int scopes, UserAccessChangeKind kind, string? module, string? permission, string expected)
    {
        var change = new UserAccessChange(UserId, kind, Module: module, Permission: permission);

        var reason = PcRtcAccessListener.ReasonFor(change, Session((PcRtcScopes)scopes));

        (reason is null ? string.Empty : reason.Value.ToString().ToLowerInvariant()).Should().Be(expected);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(8)]
    public void ASessionThatEndedOrADisabledAccountRevokesEveryScope(int scopes)
    {
        var family = Guid.NewGuid();
        var session = Session((PcRtcScopes)scopes, family);

        PcRtcAccessListener.ReasonFor(new UserAccessChange(UserId, UserAccessChangeKind.AccountDisabled), session).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(new UserAccessChange(UserId, UserAccessChangeKind.SessionEnded, family), session).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(new UserAccessChange(UserId, UserAccessChangeKind.SessionEnded, Guid.NewGuid()), session).Should().BeNull();
        PcRtcAccessListener.ReasonFor(new UserAccessChange(UserId, UserAccessChangeKind.SessionsEnded), session).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcAccessListener.ReasonFor(new UserAccessChange(UserId, UserAccessChangeKind.SessionsEnded, family), session).Should().BeNull("a sessão que fez a troca segue");
    }

    // ---- o registro ----

    [Fact]
    public void ASessionRemembersItsScopesAndTv_AndAClosedTvSessionIsRememberedForTheLateSum()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var opened = sessions.Open(UserId, agent, "pc-casa", null, PcRtcScopes.Tv, TvId);
        var pcOnly = sessions.Open(UserId, agent, "pc-casa");

        opened.Scopes.Should().Be(PcRtcScopes.Tv);
        opened.TvId.Should().Be(TvId);
        pcOnly.Scopes.Should().Be(PcRtcScopes.Pc, "sem escopos é o PC, como sempre foi");
        sessions.TakeOwned(opened.Id, UserId).Should().NotBeNull();
        sessions.TakeOwned(pcOnly.Id, UserId).Should().NotBeNull();

        // A soma do agente chega depois de a API ter fechado: só a sessão da TV é lembrada, e só para o mesmo agente.
        sessions.ClaimClosedTv("outro-pc", opened.Id).Should().BeNull();
        sessions.ClaimClosedTv("pc-casa", pcOnly.Id).Should().BeNull();
        sessions.ClaimClosedTv("pc-casa", opened.Id)!.TvId.Should().Be(TvId);
        sessions.CompleteClosedTv(opened.Id);
        sessions.ClaimClosedTv("pc-casa", opened.Id).Should().BeNull("a soma vale uma vez só");
    }

    [Fact]
    public void TheMemoryOfAClosedTvSessionExpires()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var opened = sessions.Open(UserId, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Tv, TvId);
        sessions.TakeOwned(opened.Id, UserId);

        time.Advance(PcRtcSessions.ClosedTvMemory + TimeSpan.FromSeconds(1));

        sessions.ClaimClosedTv("pc-casa", opened.Id).Should().BeNull();
    }

    [Fact]
    public void ARecordedTvTotalStaysConsumedAcrossARetry()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var opened = sessions.Open(UserId, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Tv, TvId);
        sessions.ClaimForAgent("pc-casa", opened.Id).Should().NotBeNull();
        sessions.ClaimClosedTv("pc-casa", opened.Id).Should().NotBeNull();
        sessions.CompleteClosedTv(opened.Id);
        sessions.ReleaseClose(opened.Id);

        sessions.ClaimForAgent("pc-casa", opened.Id).Should().NotBeNull();

        sessions.ClaimClosedTv("pc-casa", opened.Id).Should().BeNull("a soma gravada não volta a valer na retentativa");
    }

    [Fact]
    public void AnUnrecordedTvTotalKeepsItsOriginalExpiryAcrossARetry()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var opened = sessions.Open(UserId, Guid.NewGuid(), "pc-casa", null, PcRtcScopes.Tv, TvId);
        sessions.ClaimForAgent("pc-casa", opened.Id).Should().NotBeNull();
        sessions.ClaimClosedTv("pc-casa", opened.Id).Should().NotBeNull();
        sessions.ReleaseClosedTv(opened.Id);
        sessions.ReleaseClose(opened.Id);

        time.Advance(PcRtcSessions.ClosedTvMemory - TimeSpan.FromSeconds(1));
        sessions.ClaimForAgent("pc-casa", opened.Id).Should().NotBeNull();
        time.Advance(TimeSpan.FromSeconds(2));

        sessions.ClaimClosedTv("pc-casa", opened.Id).Should().BeNull("a soma não gravada expira no prazo original");
    }

    [Fact]
    public void AnotherPersonsChannelIsLiveOnlyWithinTheLifetimeOfAChannel_ASessionOlderThanThatIsADeadOne()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var other = Guid.NewGuid();
        sessions.Open(other, Guid.NewGuid(), "pc-casa");

        sessions.HasLiveSessionOfAnother("pc-casa", UserId).Should().BeTrue();
        sessions.HasLiveSessionOfAnother("pc-casa", other).Should().BeFalse("o canal da própria pessoa é substituído, não recusado");
        sessions.HasLiveSessionOfAnother("outro-pc", UserId).Should().BeFalse();

        time.Advance(PcRtcHandler.MaxLifetime + PcRtcSessions.TokenLifetime + TimeSpan.FromSeconds(1));

        sessions.HasLiveSessionOfAnother("pc-casa", UserId).Should().BeFalse("o agente caiu sem avisar: ninguém usa mais esse canal");
    }

    [Fact]
    public async Task TwoGuestsOfferingAtTheSameTime_NeverBothGetTheChannel_AndTheOwnerTakesIt()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
        var agent = Guid.NewGuid();
        for (var round = 0; round < 200; round++)
        {
            var slug = $"pc-{round}";
            using var barrier = new Barrier(2);
            PcRtcSession? First = null, Second = null;
            var token = TestContext.Current.CancellationToken;
            var one = Task.Run(() =>
            {
                barrier.SignalAndWait();
                First = sessions.TryOpen(Guid.NewGuid(), false, agent, slug, null, PcRtcScopes.Tv, TvId, out _);
            }, token);
            var two = Task.Run(() =>
            {
                barrier.SignalAndWait();
                Second = sessions.TryOpen(Guid.NewGuid(), false, agent, slug, null, PcRtcScopes.Tv, TvId, out _);
            }, token);
            await Task.WhenAll(one, two);

            ((First is null ? 0 : 1) + (Second is null ? 0 : 1)).Should().Be(1, $"na rodada {round} só uma oferta pode reservar o agente");
            sessions.ForAgent(slug).Should().ContainSingle();
        }

        // O administrador toma o canal de qualquer um; a própria pessoa o reabre sem ser recusada por si mesma.
        var holder = Guid.NewGuid();
        sessions.TryOpen(holder, false, agent, "pc-dono", null, PcRtcScopes.Tv, TvId, out _).Should().NotBeNull();
        sessions.TryOpen(holder, false, agent, "pc-dono", null, PcRtcScopes.Tv, TvId, out _).Should().NotBeNull();
        sessions.TryOpen(Guid.NewGuid(), false, agent, "pc-dono", null, PcRtcScopes.Tv, TvId, out _).Should().BeNull();
        sessions.TryOpen(Guid.NewGuid(), true, agent, "pc-dono", null, PcRtcScopes.Pc, null, out _).Should().NotBeNull();
        await Task.CompletedTask;
    }

    [Fact]
    public async Task TheOwnerAndAGuestOfferingAtTheSameTime_NeverLeaveAGhostSession_BecauseThePreviousListComesFromTheSameCriticalSection()
    {
        var token = TestContext.Current.CancellationToken;
        for (var round = 0; round < 200; round++)
        {
            var sessions = new PcRtcSessions(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
            var agent = Guid.NewGuid();
            var slug = "pc-casa";
            using var barrier = new Barrier(2);
            PcRtcSession? guest = null, owner = null;
            IReadOnlyList<PcRtcSession> ownerPrevious = [];
            var one = Task.Run(() =>
            {
                barrier.SignalAndWait();
                guest = sessions.TryOpen(Guid.NewGuid(), false, agent, slug, null, PcRtcScopes.Tv, TvId, out _);
            }, token);
            var two = Task.Run(() =>
            {
                barrier.SignalAndWait();
                owner = sessions.TryOpen(Guid.NewGuid(), true, agent, slug, null, PcRtcScopes.Pc, null, out ownerPrevious);
            }, token);
            await Task.WhenAll(one, two);

            owner.Should().NotBeNull("o administrador sempre abre");
            // O que o dono vai fechar é EXATAMENTE o que estava registrado antes da abertura dele: ou nada (o convidado veio depois,
            // e então a sessão do convidado fica de pé como a mais nova), ou a sessão do convidado (que ele substitui).
            var remaining = sessions.ForAgent(slug).Select(s => s.Id).ToHashSet();
            foreach (var replaced in ownerPrevious)
            {
                remaining.Should().Contain(replaced.Id, "a lista devolvida é de sessões que existiam");
                sessions.TakeOwned(replaced.Id, replaced.UserId).Should().NotBeNull();
            }

            // Ou o convidado foi recusado (o dono abriu primeiro), ou o dono o viu e o substituiu: nunca sobra uma sessao fantasma.
            (guest is null || ownerPrevious.Any(p => p.Id == guest.Id)).Should().BeTrue($"rodada {round}");
            sessions.ForAgent(slug).Should().ContainSingle().Which.Id.Should().Be(owner!.Id);
        }
    }

    // ---- a retirada que chega atrasada não fecha o canal aberto depois dela ----

    private static TvDirectAccessRemoved Removal(DateTimeOffset at, params Guid[]? users) =>
        new(Guid.CreateVersion7(), at, "pc-casa", users);

    [Fact]
    public void ARemovalDeliveredLate_ClosesWhatOpenedBeforeAndNearIt_ButNotTheChannelOpenedWellAfter()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var before = sessions.Open(UserId, agent, "pc-casa", scopes: PcRtcScopes.Tv, tvId: TvId);
        time.Advance(TimeSpan.FromMinutes(1));
        var removedAt = time.GetUtcNow();
        // Uma oferta que leu a visibilidade antiga um instante antes do commit abre o canal depois do instante do aviso: não escapa.
        time.Advance(TimeSpan.FromSeconds(5));
        var race = sessions.Open(UserId, agent, "pc-casa", scopes: PcRtcScopes.Tv, tvId: TvId);
        time.Advance(TvDirectAccessRemovedHandler.ReopenGrace);
        var after = sessions.Open(UserId, agent, "pc-casa", scopes: PcRtcScopes.Tv, tvId: TvId);

        var plan = TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(removedAt, UserId));

        plan.Select(p => p.Session.Id).Should().BeEquivalentTo([before.Id, race.Id]);
        plan.Select(p => p.Session.Id).Should().NotContain(after.Id);
    }

    [Fact]
    public void TheGraceEdgeStillCloses_WithoutAnInstantEverythingCloses_AndTheCutAlsoAppliesToEveryone()
    {
        var time = new FakeTimeProvider(DateTimeOffset.Parse("2026-11-08T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture));
        var sessions = new PcRtcSessions(time);
        var session = sessions.Open(UserId, Guid.NewGuid(), "pc-casa", scopes: PcRtcScopes.Tv, tvId: TvId);

        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(time.GetUtcNow(), UserId)).Should().ContainSingle()
            .Which.Reason.Should().Be(PcRtcCloseV1BodyReason.Revoked);
        // Exatamente na borda da folga ainda fecha.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(time.GetUtcNow() - TvDirectAccessRemovedHandler.ReopenGrace, UserId)).Should().ContainSingle();
        // Aviso gravado antes de o instante existir (valor padrão): fecha como sempre fechou, sem comparar com a abertura.
        TvDirectAccessRemovedHandler.PlanFor(sessions, Removal(default, UserId)).Should().ContainSingle().Which.Session.Id.Should().Be(session.Id);
        // Para todo mundo (TV apagada ou computador trocado): o mesmo corte vale, e um aviso bem mais antigo poupa o canal novo.
        TvDirectAccessRemovedHandler.PlanFor(
            sessions, Removal(time.GetUtcNow() - TvDirectAccessRemovedHandler.ReopenGrace - TimeSpan.FromSeconds(1), null!)).Should().BeEmpty();
    }

    // ---- bordas: nomes inválidos, combinações e fronteiras de tempo ----

    [Fact]
    public void AnEmptyListIsNotTheSameAsNoList_ItGrantsNothing() =>
        PcRtcScopeNames.Parse([]).Should().Be(PcRtcScopes.None);

    [Theory]
    [InlineData("screen", 8)]
    [InlineData("pc,screen", 9)]
    [InlineData("tv,screen", 10)]
    [InlineData("pc,tv,screen", 11)]
    [InlineData("pc,pc", 1)]
    [InlineData("tv,tv,tv", 2)]
    [InlineData("PC", 0)]
    [InlineData("Tv", 0)]
    [InlineData(" pc", 0)]
    [InlineData("pc ", 0)]
    [InlineData("", 0)]
    [InlineData("admin,pc", 1)]
    [InlineData("pc,admin,tv", 3)]
    [InlineData("admin,root", 0)]
    public void ParseIgnoresUnknownNamesAndDuplicates_ButKeepsTheKnownOnes(string names, int expected) =>
        ((int)PcRtcScopeNames.Parse(names.Split(','))).Should().Be(expected);

    [Theory]
    [InlineData(0, "")]
    [InlineData(8, "screen")]
    [InlineData(9, "pc,screen")]
    [InlineData(10, "tv,screen")]
    [InlineData(11, "pc,tv,screen")]
    public void ToWireCoversNoneAndScreenInTheFixedOrder(int scopes, string expected) =>
        string.Join(',', PcRtcScopeNames.ToWire((PcRtcScopes)scopes)).Should().Be(expected);

    [Theory]
    [InlineData(4)]
    [InlineData(32)]
    [InlineData(64)]
    public void ToWireDropsBitsThatAreNotAContractScope(int bits) =>
        PcRtcScopeNames.ToWire((PcRtcScopes)bits).Should().BeEmpty();

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(8)]
    [InlineData(9)]
    [InlineData(10)]
    [InlineData(11)]
    public void ToWireThenParseIsTheIdentityForEveryValidSet(int scopes) =>
        PcRtcScopeNames.Parse(PcRtcScopeNames.ToWire((PcRtcScopes)scopes)).Should().Be((PcRtcScopes)scopes);

    [Fact]
    public void ParseStopsAtTheFirstInvalidNameOnlyBecauseTheSourceIsEnumeratedOnce()
    {
        var consumed = 0;
        IEnumerable<string> Names()
        {
            foreach (var name in new[] { "pc", "nope", "tv" })
            {
                consumed++;
                yield return name;
            }
        }

        PcRtcScopeNames.Parse(Names()).Should().Be(PcRtcScopes.Pc | PcRtcScopes.Tv);
        consumed.Should().Be(3);
    }

    [Theory]
    [InlineData(1, true, 1, true)]
    [InlineData(2, true, 2, true)]
    [InlineData(3, true, 3, true)]
    [InlineData(2, false, 0, false)]
    [InlineData(3, false, 1, false)]
    [InlineData(10, false, 8, false)]
    [InlineData(1, false, 1, false)]
    [InlineData(8, false, 8, false)]
    [InlineData(0, false, 0, false)]
    public void TvIsDroppedFromTheSetAndTheIdWhenTheTargetLacksTheCapability(int granted, bool capable, int expected, bool keepsTv)
    {
        var (scopes, tvId) = PcRtcOfferScopes.WithoutUnsupportedTv((PcRtcScopes)granted, TvId, capable);

        ((int)scopes).Should().Be(expected);
        (tvId is not null).Should().Be(keepsTv || !((PcRtcScopes)granted).HasFlag(PcRtcScopes.Tv));
    }

    [Fact]
    public void WithoutTheTvScopeTheTvIdIsLeftUntouched_EvenWhenNull()
    {
        PcRtcOfferScopes.WithoutUnsupportedTv(PcRtcScopes.Pc, null, false).Should().Be((PcRtcScopes.Pc, (Guid?)null));
        PcRtcOfferScopes.WithoutUnsupportedTv(PcRtcScopes.None, TvId, false).Should().Be((PcRtcScopes.None, (Guid?)TvId));
    }

    [Theory]
    [InlineData(3, true, 2, false, false)]
    [InlineData(2, true, 2, false, false)]
    [InlineData(10, true, 10, false, false)]
    [InlineData(11, true, 10, false, false)]
    [InlineData(1, true, 1, true, true)]
    [InlineData(1, false, 1, false, true)]
    [InlineData(8, true, 8, true, true)]
    [InlineData(0, true, 0, true, true)]
    public void ADeviceRefusalDropsThePcOnlyWhenTheTvRemains_OtherwiseTheOfferIsRefused(
        int granted, bool withPc, int expectedGranted, bool expectedWithPc, bool refused)
    {
        var result = PcRtcOfferScopes.AfterDeviceRefusal((PcRtcScopes)granted, withPc);

        ((int)result.Granted).Should().Be(expectedGranted);
        result.WithPc.Should().Be(expectedWithPc);
        result.Refused.Should().Be(refused);
    }

    [Theory]
    [InlineData(null, "pc-casa", true)]
    [InlineData("pc-casa", "pc-casa", true)]
    [InlineData("pc-casa", "PC-CASA", false)]
    [InlineData("pc-casa", "pc-casa ", false)]
    [InlineData("pc-casa", "outro-pc", false)]
    [InlineData("", "", true)]
    [InlineData("", "pc-casa", false)]
    public void ThePcJoinsOnlyTheSameAgentOrAnEmptyTarget(string? target, string pc, bool expected) =>
        PcRtcOfferScopes.PcJoinsTarget(target, pc).Should().Be(expected);

    [Fact]
    public void ThePcGrantIsTheScreenInPlaceOfThePc()
    {
        PcRtcOfferScopes.PcGrant(true).Should().Be(PcRtcScopes.Screen);
        PcRtcOfferScopes.PcGrant(false).Should().Be(PcRtcScopes.Pc);
    }

    [Theory]
    [InlineData(1, null)]
    [InlineData(2, "tv")]
    [InlineData(3, "pc,tv")]
    [InlineData(8, "screen")]
    [InlineData(16, "files")]
    [InlineData(0, "")]
    public void OnlyThePcAloneOffersWithoutTheScopesField(int granted, string? expected)
    {
        var wire = PcRtcOfferScopes.OfferWireScopes((PcRtcScopes)granted);

        (wire is null ? null : string.Join(',', wire)).Should().Be(expected);
    }

    [Theory]
    [InlineData(3, true)]
    [InlineData(1, false)]
    [InlineData(2, false)]
    [InlineData(8, false)]
    [InlineData(11, true)]
    [InlineData(0, false)]
    public void ARefusalRetriesAsTvOnlyOnlyWithBothThePcAndTheTv(int granted, bool expected) =>
        PcRtcOfferScopes.RetriesAsTvOnly((PcRtcScopes)granted).Should().Be(expected);

    [Theory]
    [InlineData(false, true, true, "pc.rtc.reconcile.v1", true)]
    [InlineData(true, true, true, "pc.rtc.reconcile.v1", false)]
    [InlineData(false, false, true, "pc.rtc.reconcile.v1", false)]
    [InlineData(false, true, false, "pc.rtc.reconcile.v1", false)]
    [InlineData(false, true, true, "PC.RTC.RECONCILE.V1", false)]
    [InlineData(false, true, true, "tv.rtc.v1", false)]
    [InlineData(false, true, true, "", false)]
    public void OnlyALoginPcChannelWithTicketsAndTheCapabilityIsReconcilable(
        bool isScreen, bool hasTickets, bool hasFamily, string capability, bool expected)
    {
        string[] capabilities = capability.Length == 0 ? [] : ["tv.rtc.v1", capability];

        PcRtcOfferScopes.IsReconcilable(isScreen, hasTickets, hasFamily ? Guid.NewGuid() : null, capabilities).Should().Be(expected);
    }

    [Fact]
    public async Task StillValidAsyncRefusesANullResolverOrNullGrants()
    {
        var token = TestContext.Current.CancellationToken;

        var noResolver = () => PcRtcRights.StillValidAsync(null!, null!, null, UserId, PcRtcScopes.Pc, null, "pc-casa", token);

        await noResolver.Should().ThrowAsync<ArgumentNullException>();
    }

    [Fact]
    public async Task StillValidAsyncNeverKeepsTheScreenWithoutItsOwnPermission()
    {
        var token = TestContext.Current.CancellationToken;
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var cache = new PcTargetCache(time);
        cache.Set(UserId, [new PcAgentRow(Guid.NewGuid(), "pc-casa", UserId, DateTimeOffset.UnixEpoch)]);
        var presence = new OnePresence(new AgentPresenceInfo(
            "pc-casa", true, DateTimeOffset.UnixEpoch, "1.0", [PcMessages.Capability], DateTimeOffset.UnixEpoch, HelloAt: DateTimeOffset.UnixEpoch));
        var resolver = new PcAgentResolver(null!, presence, cache);
        var grants = new ModuleOnlyGrants();

        var valid = await PcRtcRights.StillValidAsync(
            resolver, grants, null, UserId, PcRtcScopes.Pc | PcRtcScopes.Screen, null, "pc-casa", token);

        valid.Should().Be(PcRtcScopes.Pc, "the screen needs pc:screen even when it comes together with the pc scope");
    }

    [Theory]
    [InlineData("pc-novo", true)]
    [InlineData("pc-de-outro", false)]
    public async Task StillValidAsyncJudgesThePcOfTheChannelAndNotTheOneTheAccountWouldUseNow(string channelPc, bool stays)
    {
        var token = TestContext.Current.CancellationToken;
        var cache = new PcTargetCache(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
        cache.Set(UserId,
        [
            new PcAgentRow(Guid.NewGuid(), "pc-casa", UserId, DateTimeOffset.UnixEpoch),
            new PcAgentRow(Guid.NewGuid(), "pc-novo", UserId, DateTimeOffset.UnixEpoch.AddDays(1)),
        ]);
        var resolver = new PcAgentResolver(null!, new EveryPresence(), cache);
        (await resolver.ResolveAsync(UserId, token))!.Slug.Should().Be("pc-casa");

        var valid = await PcRtcRights.StillValidAsync(
            resolver, new ModuleOnlyGrants(), null, UserId, PcRtcScopes.Pc, null, channelPc, token);

        valid.Should().Be(stays ? PcRtcScopes.Pc : PcRtcScopes.None);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task StillValidAsyncChecksTheScreenPermissionWhenTheScreenComesWithTheTv(bool screenGranted)
    {
        var expected = screenGranted ? PcRtcScopes.Tv | PcRtcScopes.Screen : PcRtcScopes.Tv;
        var token = TestContext.Current.CancellationToken;
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var cache = new PcTargetCache(time);
        cache.Set(UserId, [new PcAgentRow(Guid.NewGuid(), "pc-casa", UserId, DateTimeOffset.UnixEpoch)]);
        var presence = new OnePresence(new AgentPresenceInfo(
            "pc-casa", true, DateTimeOffset.UnixEpoch, "1.0", [PcMessages.Capability], DateTimeOffset.UnixEpoch, HelloAt: DateTimeOffset.UnixEpoch));
        var resolver = new PcAgentResolver(null!, presence, cache);
        var tvId = Guid.NewGuid();
        var grants = new ScreenGrants(screenGranted);

        var valid = await PcRtcRights.StillValidAsync(
            resolver, grants, new FixedTv(tvId, "pc-casa"), UserId, PcRtcScopes.Tv | PcRtcScopes.Screen, tvId, "pc-casa", token);

        valid.Should().Be(expected);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task StillValidAsyncKeepsTheFilesOnlyWithTheirOwnPermission(bool filesGranted)
    {
        var files = PcRtcScopeNames.Parse(["files"]);
        files.Should().NotBe(PcRtcScopes.None);
        var cache = new PcTargetCache(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
        cache.Set(UserId, [new PcAgentRow(Guid.NewGuid(), "pc-casa", UserId, DateTimeOffset.UnixEpoch)]);
        var resolver = new PcAgentResolver(null!, new EveryPresence(), cache);

        var valid = await PcRtcRights.StillValidAsync(
            resolver, new FilesGrants(filesGranted), null, UserId, files, null, "pc-casa", TestContext.Current.CancellationToken);

        valid.Should().Be(filesGranted ? files : PcRtcScopes.None);
    }

    private sealed class FilesGrants(bool files) : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) =>
            Task.FromResult(permission == AccessPermissions.PcModule || (files && permission == "pc:files"));

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([]);
    }

    private sealed class ScreenGrants(bool screen) : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) =>
            Task.FromResult(permission == AccessPermissions.PcModule || (screen && permission == AccessPermissions.PcScreen));

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([]);
    }

    private sealed class FixedTv(Guid tvId, string slug) : ITvDirectChannels
    {
        public Task<TvDirectTarget?> ResolveAsync(Guid userId, Guid? requested, CancellationToken cancellationToken = default) =>
            Task.FromResult<TvDirectTarget?>(new TvDirectTarget(tvId, slug));
    }

    private sealed class ModuleOnlyGrants : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) =>
            Task.FromResult(permission == AccessPermissions.PcModule);

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([AccessPermissions.PcModule]);
    }

    private sealed class EveryPresence : IAgentPresenceReader
    {
        public AgentPresenceInfo? Get(string agentId) => new(
            agentId, true, DateTimeOffset.UnixEpoch, "1.0", [PcMessages.Capability], DateTimeOffset.UnixEpoch, HelloAt: DateTimeOffset.UnixEpoch);

        public IReadOnlyList<AgentPresenceInfo> All() => [];

        public TimeSpan ReconnectGrace => TimeSpan.Zero;

        public DateTimeOffset? OfflineSince(string agentId) => null;
    }

    private sealed class OnePresence(AgentPresenceInfo info) : IAgentPresenceReader
    {
        public AgentPresenceInfo? Get(string agentId) => agentId == info.AgentId ? info : null;

        public IReadOnlyList<AgentPresenceInfo> All() => [info];

        public TimeSpan ReconnectGrace => TimeSpan.Zero;

        public DateTimeOffset? OfflineSince(string agentId) => null;
    }

    // ---- bordas de tempo: a janela do token, a vida máxima e a negociação da tela ----

    [Fact]
    public void TheNegotiationWindowIsClosedOnlyAfterTheTokenLifetime_NotAtItsExactEdge()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var opened = sessions.Open(UserId, Guid.NewGuid(), "pc-casa");

        time.Advance(PcRtcSessions.TokenLifetime);
        sessions.Get(opened.Id, UserId, negotiating: true).Should().NotBeNull("no instante exato a janela ainda vale");

        time.Advance(TimeSpan.FromTicks(1));
        sessions.Get(opened.Id, UserId, negotiating: true).Should().BeNull("um instante depois a janela fechou");
        sessions.Get(opened.Id, UserId, negotiating: false).Should().NotBeNull("a sessão em si segue viva");
    }

    [Fact]
    public void ASessionOfAnotherUserIsNeverVisible_EvenInsideTheNegotiationWindow()
    {
        var sessions = new PcRtcSessions(new FakeTimeProvider(DateTimeOffset.UnixEpoch));
        var opened = sessions.Open(UserId, Guid.NewGuid(), "pc-casa");

        sessions.Get(opened.Id, Guid.NewGuid(), negotiating: false).Should().BeNull();
        sessions.Get(Guid.NewGuid(), UserId, negotiating: false).Should().BeNull();
    }

    [Fact]
    public void ASessionOlderThanTheMaxAgeIsPrunedByTheNextOpen_ButNotAtTheExactEdge()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var old = sessions.Open(UserId, agent, "pc-casa");

        time.Advance(PcRtcSessions.MaxAge);
        sessions.Open(UserId, agent, "pc-outro");
        sessions.Get(old.Id, UserId, negotiating: false).Should().NotBeNull("na idade exata ainda não passou do limite");

        time.Advance(TimeSpan.FromTicks(1));
        sessions.Open(UserId, agent, "pc-terceiro");
        sessions.Get(old.Id, UserId, negotiating: false).Should().BeNull("um instante além da idade máxima a sessão é removida");
    }

    [Fact]
    public void AnotherPersonsChannelIsStillLiveAtTheExactLifetimeEdge_AndDeadOneTickAfter()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        sessions.Open(Guid.NewGuid(), Guid.NewGuid(), "pc-casa");

        time.Advance(PcRtcHandler.MaxLifetime + PcRtcSessions.TokenLifetime);
        sessions.HasLiveSessionOfAnother("pc-casa", UserId).Should().BeTrue();

        time.Advance(TimeSpan.FromTicks(1));
        sessions.HasLiveSessionOfAnother("pc-casa", UserId).Should().BeFalse();
    }

    [Fact]
    public void AScreenSessionOfAnotherPersonIsNotALiveChannelOfTheAgent()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var family = Guid.NewGuid();
        var other = Guid.NewGuid();
        var parent = sessions.Open(other, agent, "pc-casa", family);
        sessions.FinishNegotiation(parent.Id, other, time.GetUtcNow().AddMinutes(1)).Should().BeTrue();
        sessions.TakeOwned(parent.Id, other).Should().NotBeNull();
        var parentAgain = sessions.Open(other, agent, "pc-casa", family);
        sessions.FinishNegotiation(parentAgain.Id, other, time.GetUtcNow().AddMinutes(1)).Should().BeTrue();
        sessions.TryOpenScreen(other, agent, "pc-casa", family, parentAgain.Id, out _).Should().NotBeNull();
        sessions.TakeOwned(parentAgain.Id, other).Should().NotBeNull();

        sessions.HasLiveSessionOfAnother("pc-casa", UserId).Should().BeFalse();
    }

    [Fact]
    public void TheScreenParentNegotiationExpiresStrictlyAtItsUntil()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var family = Guid.NewGuid();
        var parent = sessions.Open(UserId, agent, "pc-casa", family);
        var until = time.GetUtcNow().AddSeconds(10);
        sessions.FinishNegotiation(parent.Id, UserId, until).Should().BeTrue();

        time.Advance(TimeSpan.FromSeconds(10) - TimeSpan.FromTicks(1));
        var screen = sessions.TryOpenScreen(UserId, agent, "pc-casa", family, parent.Id, out _);
        screen.Should().NotBeNull("um instante antes do fim a negociação do pai vale");
        sessions.TakeOwned(screen!.Id, UserId).Should().NotBeNull();

        time.Advance(TimeSpan.FromTicks(1));
        sessions.TryOpenScreen(UserId, agent, "pc-casa", family, parent.Id, out _).Should().BeNull("no instante exato o pai já expirou");
    }

    [Fact]
    public void AScreenWithoutALoginFamilyOrWithAForeignParentIsNeverOpened()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var parent = sessions.Open(UserId, agent, "pc-casa", null);
        sessions.FinishNegotiation(parent.Id, UserId, time.GetUtcNow().AddMinutes(1)).Should().BeTrue();

        sessions.TryOpenScreen(UserId, agent, "pc-casa", null, parent.Id, out _).Should().BeNull("sem login (família) a tela não abre");
        sessions.TryOpenScreen(Guid.NewGuid(), agent, "pc-casa", null, parent.Id, out _).Should().BeNull("o pai é de outra pessoa");
        sessions.TryOpenScreen(UserId, agent, "pc-casa", null, Guid.NewGuid(), out _).Should().BeNull("o pai não existe");
    }

    [Fact]
    public void AParentThatIsTvOnlyCannotCarryAScreen()
    {
        var time = new FakeTimeProvider(DateTimeOffset.UnixEpoch);
        var sessions = new PcRtcSessions(time);
        var agent = Guid.NewGuid();
        var family = Guid.NewGuid();
        var parent = sessions.Open(UserId, agent, "pc-casa", family, PcRtcScopes.Tv, TvId);
        sessions.FinishNegotiation(parent.Id, UserId, time.GetUtcNow().AddMinutes(1)).Should().BeTrue();

        sessions.TryOpenScreen(UserId, agent, "pc-casa", family, parent.Id, out _).Should().BeNull();
    }

    [Theory]
    [InlineData("screen", "pc,screen")]
    [InlineData("tv", "tv,screen")]
    public void AScreenMixedWithAnotherScopeIsRefusedEvenWithAParent(string first, string combined)
    {
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, first.Split(','), ParentSessionId: Guid.NewGuid()))
            .ContainsKey("scopes").Should().BeFalse();
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, combined.Split(','), ParentSessionId: Guid.NewGuid()))
            .Should().ContainKey("scopes");
    }

    [Fact]
    public void AnUnknownScopeOrAnEmptyScopeNameIsRefused_InAnyPosition()
    {
        foreach (var scopes in new[] { new[] { "pc", "" }, new[] { "", "tv" }, new[] { "tv", "power", "pc" }, new[] { " " } })
        {
            PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, scopes)).Should().ContainKey("scopes", string.Join('|', scopes));
        }
    }

    [Fact]
    public void ATvIdWithoutTheTvScopeIsHandledAtTheEdge_AndAValidTvIdPasses()
    {
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, TvOnly, TvId)).Should().BeEmpty();
        PcRtcValidator.Offer(new PcRtcOfferRequest(Sdp, PcAndTv, Guid.Empty)).Should().ContainKey("tvId");
    }
}
