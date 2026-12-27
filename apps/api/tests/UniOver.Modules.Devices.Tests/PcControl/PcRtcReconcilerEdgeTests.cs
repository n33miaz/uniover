using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do reconciliador do canal direto: entradas vazias, agente fora do ar ou sem a capacidade, bilhetes ruins no meio de um lote e as transições de estado de cada canal.</summary>
public sealed class PcRtcReconcilerEdgeTests
{
    private const string Slug = "pc-casa";
    private static readonly Guid Alice = Guid.Parse("22222222-2222-7222-8222-222222222222");
    private static readonly Guid Family = Guid.Parse("44444444-4444-7444-8444-444444444444");
    private static readonly Guid Tv = Guid.Parse("55555555-5555-7555-8555-555555555555");
    private static readonly Guid Agent = Guid.Parse("66666666-6666-7666-8666-666666666666");
    private static readonly DateTimeOffset Start = DateTimeOffset.Parse("2026-11-11T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture);
    private static readonly PcRtcScopes[] AllScopes = [PcRtcScopes.None, PcRtcScopes.Pc, PcRtcScopes.Tv, PcRtcScopes.Pc | PcRtcScopes.Tv];

    private static string KeyOf(byte seed) => Convert.ToBase64String(Enumerable.Range(0, 32).Select(i => (byte)(seed + i)).ToArray());

    private static PcRtcTicketClaims Claims(Guid? session = null, PcRtcScopes scopes = PcRtcScopes.Pc, string? device = null, DateTimeOffset? issued = null, TimeSpan? lifetime = null) =>
        new(session ?? Guid.CreateVersion7(), Alice, Family, device, scopes, scopes.HasFlag(PcRtcScopes.Tv) ? Tv : null, Slug, issued ?? Start, (issued ?? Start) + (lifetime ?? TimeSpan.FromMinutes(15)));

    private sealed class Rig
    {
        public Rig(PcTarget? agent, string[]? capabilities = null)
        {
            Time = new FakeTimeProvider(Start);
            Sessions = new PcRtcSessions(Time);
            Tickets = new PcRtcTickets(JwtKeySet.Create(
                new JwtKeyOptions { SigningKey = KeyOf(1) }, Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance));
            DeviceStates = new PcDeviceStates(Time);
            Authority = new FakeAuthority(agent ?? (capabilities is null ? null : new PcTarget(Agent, Slug, true, capabilities, Start)));
            Closer = new FakeCloser(Sessions);
            Reconciler = new PcRtcReconciler(
                Authority, Families, Gateway, Sessions, Closer, Tickets, DeviceStates, Time,
                Microsoft.Extensions.Logging.Abstractions.NullLogger<PcRtcReconciler>.Instance);
        }

        public static Rig Declaring() => new(null, ["pc.rtc.v1", PcMessages.RtcReconcileCapability]);

        public FakeTimeProvider Time { get; }

        public PcRtcSessions Sessions { get; }

        public PcRtcTickets Tickets { get; }

        public PcDeviceStates DeviceStates { get; }

        public FakeAuthority Authority { get; }

        public FakeFamilies Families { get; } = new();

        public FakeGateway Gateway { get; } = new();

        public FakeCloser Closer { get; }

        public PcRtcReconciler Reconciler { get; }

        public PcRtcClaim Claim(PcRtcTicketClaims? claims = null)
        {
            var ticket = claims ?? Claims();
            return new PcRtcClaim(ticket.SessionId, Tickets.Issue(ticket));
        }

        public Task RunAsync(params PcRtcClaim[] claims) => Reconciler.ReconcileAsync(Slug, claims, CancellationToken.None);

        public List<Guid> Confirmed => [.. Gateway.Sent.Where(m => m.Type == "pc.rtc.reconciled.v1").Select(m => m.Body.GetProperty("sessionIds")[0].GetGuid())];
    }

    private sealed class FakeAuthority(PcTarget? agent) : IPcRtcReconcileAuthority
    {
        public PcRtcScopes? Valid { get; set; }

        public int AgentCalls { get; private set; }

        public int ScopeCalls { get; private set; }

        public Task<PcTarget?> AgentAsync(string slug, CancellationToken cancellationToken)
        {
            AgentCalls++;
            return Task.FromResult(agent);
        }

        public Task<PcRtcScopes> ValidScopesAsync(Guid userId, PcRtcScopes scopes, Guid? tvId, string agentSlug, CancellationToken cancellationToken, DateTimeOffset? lives = null)
        {
            ScopeCalls++;
            return Task.FromResult(Valid ?? scopes);
        }
    }

    private sealed class FakeFamilies : ISessionFamilyDirectory
    {
        public bool Active { get; set; } = true;

        public Task<bool> IsActiveAsync(Guid userId, Guid familyId, CancellationToken cancellationToken = default) => Task.FromResult(Active);
    }

    private sealed class FakeGateway : IAgentGateway
    {
        public List<OutboundMessage> Sent { get; } = [];

        public Task<UniOver.SharedKernel.Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default)
        {
            Sent.Add(message);
            return Task.FromResult(UniOver.SharedKernel.Result.Success());
        }

        public Task<UniOver.SharedKernel.Result<AgentReply>> RequestAsync(string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();
    }

    private sealed class FakeCloser(PcRtcSessions sessions, bool fails = false) : IPcRtcCloser
    {
        public List<(Guid Id, Guid User, PcRtcCloseV1BodyReason Reason)> Closed { get; } = [];

        public Task CloseAsync(IReadOnlyList<(PcRtcSession Session, PcRtcCloseV1BodyReason Reason)> plan, CancellationToken cancellationToken)
        {
            if (fails)
            {
                throw new InvalidOperationException("closer down");
            }

            foreach (var (session, reason) in plan)
            {
                Closed.Add((session.Id, session.UserId, reason));
                sessions.TakeOwned(session.Id, session.UserId);
            }

            return Task.CompletedTask;
        }
    }

    // ---- entradas vazias e agente que não serve ----

    [Fact]
    public async Task NullClaims_AreRejectedBeforeAnythingIsConsulted()
    {
        var rig = Rig.Declaring();

        var act = () => rig.Reconciler.ReconcileAsync(Slug, null!, CancellationToken.None);

        await act.Should().ThrowAsync<ArgumentNullException>();
        rig.Authority.AgentCalls.Should().Be(0);
    }

    [Fact]
    public async Task NoClaims_DoNotEvenLookUpTheAgent_AndSendNothing()
    {
        var rig = Rig.Declaring();

        await rig.RunAsync();

        rig.Authority.AgentCalls.Should().Be(0, "sem o que reconciliar, nem se pergunta pelo agente");
        rig.Gateway.Sent.Should().BeEmpty();
        rig.Closer.Closed.Should().BeEmpty();
    }

    [Fact]
    public async Task AnUnknownOrRevokedAgent_IsIgnored_WithoutRebuildingOrClosingAnything()
    {
        var rig = new Rig(null);

        await rig.RunAsync(rig.Claim());

        rig.Authority.AgentCalls.Should().Be(1);
        rig.Gateway.Sent.Should().BeEmpty();
        rig.Closer.Closed.Should().BeEmpty();
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Fact]
    public async Task AnAgentKnownButNotConnected_IsIgnored_EvenIfItDeclaresTheCapability()
    {
        var rig = new Rig(new PcTarget(Agent, Slug, false, [PcMessages.RtcReconcileCapability], Start));

        await rig.RunAsync(rig.Claim());

        rig.Gateway.Sent.Should().BeEmpty();
        rig.Closer.Closed.Should().BeEmpty();
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Theory]
    [InlineData("PC.RTC.RECONCILE.V1")]
    [InlineData(" pc.rtc.reconcile.v1")]
    [InlineData("pc.rtc.reconcile.v1 ")]
    [InlineData("pc.rtc.reconcile")]
    [InlineData("")]
    public async Task TheCapabilityIsMatchedExactly_AnyOtherSpellingIsIgnored(string declared)
    {
        var rig = new Rig(new PcTarget(Agent, Slug, true, [declared], Start));

        await rig.RunAsync(rig.Claim());

        rig.Gateway.Sent.Should().BeEmpty();
        rig.Closer.Closed.Should().BeEmpty();
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Fact]
    public async Task AnAgentWithNoCapabilitiesAtAll_IsIgnored()
    {
        var rig = new Rig(new PcTarget(Agent, Slug, true, [], Start));

        await rig.RunAsync(rig.Claim());

        rig.Gateway.Sent.Should().BeEmpty();
        rig.Authority.ScopeCalls.Should().Be(0);
    }

    // ---- bilhetes ruins ----

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData(".")]
    [InlineData("a.b")]
    public async Task AnEmptyOrRubbishTicket_IsRefused_AndTheClosedPersonIsNobody(string ticket)
    {
        var rig = Rig.Declaring();
        var id = Guid.CreateVersion7();

        await rig.RunAsync(new PcRtcClaim(id, ticket));

        rig.Closer.Closed.Should().Equal([(id, Guid.Empty, PcRtcCloseV1BodyReason.Revoked)], "sem prova, nenhuma pessoa é citada");
        rig.Confirmed.Should().BeEmpty();
        rig.Authority.ScopeCalls.Should().Be(0);
    }

    [Fact]
    public async Task AClaimWithAnEmptySessionId_IsRefused()
    {
        var rig = Rig.Declaring();
        var claim = rig.Claim(Claims(session: Guid.CreateVersion7()));

        await rig.RunAsync(claim with { SessionId = Guid.Empty });

        rig.Confirmed.Should().BeEmpty();
        rig.Closer.Closed.Should().ContainSingle().Which.Id.Should().Be(Guid.Empty);
        rig.Sessions.ForAgent(Slug).Should().BeEmpty();
    }

    [Fact]
    public async Task ARefusedClaimThatNamesALiveSessionOfSomeoneElse_DoesNotTouchIt()
    {
        var rig = Rig.Declaring();
        var live = rig.Sessions.Open(Alice, Agent, Slug);

        await rig.RunAsync(new PcRtcClaim(live.Id, "lixo"));

        rig.Sessions.Get(live.Id, Alice, negotiating: false).Should().NotBeNull("sem pessoa provada, o fechamento não alcança a sessão viva");
        rig.Confirmed.Should().BeEmpty();
    }

    [Fact]
    public async Task ABadClaimInTheMiddleOfABatch_DoesNotStopTheGoodOnes()
    {
        var rig = Rig.Declaring();
        var first = rig.Claim(Claims());
        var bad = new PcRtcClaim(Guid.CreateVersion7(), "lixo");
        var other = rig.Claim(Claims());

        await rig.RunAsync(first, bad, other);

        rig.Closer.Closed.Select(c => c.Id).Should().Contain(bad.SessionId).And.Contain(other.SessionId, "o agente só tem um canal: o segundo bom é substituído");
        rig.Confirmed.Should().Equal(first.SessionId);
    }

    [Fact]
    public async Task TheTicketIsCheckedAtTheMomentOfEachClaim_NotOnceForTheBatch()
    {
        var rig = Rig.Declaring();
        var claim = rig.Claim(Claims(lifetime: TimeSpan.FromSeconds(10)));
        rig.Time.Advance(TimeSpan.FromSeconds(10));

        await rig.RunAsync(claim);

        rig.Confirmed.Should().BeEmpty("no instante exato do fim o bilhete já não vale");
        rig.Closer.Closed.Should().ContainSingle();
    }

    // ---- o relógio do bilhete ----

    [Fact]
    public async Task ATicketIssuedInTheFuture_IsRebuiltOpenedNow_NotInTheFuture()
    {
        var rig = Rig.Declaring();
        var claim = rig.Claim(Claims(issued: Start.AddMinutes(5)));

        await rig.RunAsync(claim);

        var session = rig.Sessions.Get(claim.SessionId, Alice, negotiating: false);
        session.Should().NotBeNull();
        session!.OpenedAt.Should().Be(Start, "o relógio do bilhete nunca adianta a abertura");
    }

    [Fact]
    public async Task TheNegotiationWindowOfARebuiltSession_IsTheTicketEndMinusTheTokenLifetime()
    {
        var rig = Rig.Declaring();
        var claims = Claims();
        var claim = rig.Claim(claims);

        await rig.RunAsync(claim);

        rig.Sessions.Get(claim.SessionId, Alice, negotiating: false)!.NegotiatedUntil.Should().Be(claims.ExpiresAt - PcRtcSessions.TokenLifetime);
    }

    // ---- aparelho recusado ----

    [Theory]
    [InlineData("denied")]
    [InlineData("pending")]
    public async Task ARefusedOrPendingDevice_LosesThePc_AndAPcOnlyChannelIsRevoked(string state)
    {
        var rig = Rig.Declaring();
        rig.DeviceStates.Set(Slug, "dev-1", state);
        var claim = rig.Claim(Claims(device: "dev-1"));

        await rig.RunAsync(claim);

        rig.Confirmed.Should().BeEmpty();
        rig.Closer.Closed.Should().Equal([(claim.SessionId, Alice, PcRtcCloseV1BodyReason.Revoked)]);
    }

    [Fact]
    public async Task ARefusedDevice_OnAPcAndTvChannel_IsRescopedToTheTv()
    {
        var rig = Rig.Declaring();
        rig.DeviceStates.Set(Slug, "dev-1", "denied");
        var claim = rig.Claim(Claims(scopes: PcRtcScopes.Pc | PcRtcScopes.Tv, device: "dev-1"));

        await rig.RunAsync(claim);

        rig.Confirmed.Should().BeEmpty();
        rig.Closer.Closed.Should().Equal([(claim.SessionId, Alice, PcRtcCloseV1BodyReason.Rescoped)]);
    }

    [Fact]
    public async Task ARefusalOfAnotherDevice_OrOfAnotherAgent_DoesNotAffectTheChannel()
    {
        var rig = Rig.Declaring();
        rig.DeviceStates.Set(Slug, "outro-aparelho", "denied");
        rig.DeviceStates.Set("outro-pc", "dev-1", "denied");
        var claim = rig.Claim(Claims(device: "dev-1"));

        await rig.RunAsync(claim);

        rig.Confirmed.Should().Equal(claim.SessionId);
        rig.Closer.Closed.Should().BeEmpty();
    }

    [Fact]
    public async Task AnExpiredRefusal_OrAnApprovedDevice_IsNotHeldAgainstTheChannel()
    {
        var rig = Rig.Declaring();
        rig.DeviceStates.Set(Slug, "dev-1", "denied");
        rig.Time.Advance(PcDeviceStates.Validity);
        var claim = rig.Claim(Claims(device: "dev-1"));

        await rig.RunAsync(claim);

        rig.Confirmed.Should().Equal([claim.SessionId]);

        var approved = Rig.Declaring();
        approved.DeviceStates.Set(Slug, "dev-1", "denied");
        approved.DeviceStates.Set(Slug, "dev-1", "approved");
        var second = approved.Claim(Claims(device: "dev-1"));
        await approved.RunAsync(second);
        approved.Confirmed.Should().Equal(second.SessionId);
    }

    [Fact]
    public async Task ARefusedDevice_DoesNotAffectATvOnlyChannel_AndATicketWithoutDeviceIsNotChecked()
    {
        var rig = Rig.Declaring();
        rig.DeviceStates.Set(Slug, "dev-1", "denied");
        var tvOnly = rig.Claim(Claims(scopes: PcRtcScopes.Tv, device: "dev-1"));

        await rig.RunAsync(tvOnly);

        rig.Confirmed.Should().Equal([tvOnly.SessionId]);

        var noDevice = Rig.Declaring();
        noDevice.DeviceStates.Set(Slug, "dev-1", "denied");
        var anonymous = noDevice.Claim(Claims(device: null));
        await noDevice.RunAsync(anonymous);
        noDevice.Confirmed.Should().Equal(anonymous.SessionId);
    }

    // ---- escopos ----

    [Fact]
    public async Task ARightsCheckThatReturnsMoreThanWasAsked_KeepsTheChannelAsItWas()
    {
        var rig = Rig.Declaring();
        rig.Authority.Valid = PcRtcScopes.Pc | PcRtcScopes.Tv;
        var claim = rig.Claim(Claims(scopes: PcRtcScopes.Pc));

        await rig.RunAsync(claim);

        rig.Confirmed.Should().Equal(claim.SessionId);
        rig.Closer.Closed.Should().BeEmpty();
    }

    [Fact]
    public async Task ARightsCheckThatReturnsOnlyAnUnaskedScope_RevokesTheChannel()
    {
        var rig = Rig.Declaring();
        rig.Authority.Valid = PcRtcScopes.Tv;
        var claim = rig.Claim(Claims(scopes: PcRtcScopes.Pc));

        await rig.RunAsync(claim);

        rig.Closer.Closed.Should().Equal([(claim.SessionId, Alice, PcRtcCloseV1BodyReason.Revoked)]);
    }

    [Fact]
    public async Task AnInactiveLoginSession_SkipsTheRightsCheckEntirely()
    {
        var rig = Rig.Declaring();
        rig.Families.Active = false;

        await rig.RunAsync(rig.Claim());

        rig.Authority.ScopeCalls.Should().Be(0);
    }

    [Fact]
    public async Task ATicketWithoutFamily_SkipsTheRightsCheck_AndIsRevoked()
    {
        var rig = Rig.Declaring();
        var claim = rig.Claim(Claims() with { Family = null });

        await rig.RunAsync(claim);

        rig.Authority.ScopeCalls.Should().Be(0);
        rig.Closer.Closed.Should().Equal([(claim.SessionId, Alice, PcRtcCloseV1BodyReason.Revoked)]);
    }

    // ---- transições de estado ----

    [Fact]
    public async Task TheSameClaimTwiceInARow_IsConfirmedOnlyOnTheFirstRun_AndStaysInTheRegistry()
    {
        var rig = Rig.Declaring();
        var claim = rig.Claim();

        await rig.RunAsync(claim);
        await rig.RunAsync(claim);

        rig.Confirmed.Should().Equal(claim.SessionId, claim.SessionId);
        rig.Closer.Closed.Should().BeEmpty("a segunda leitura encontra a sessão já registrada e a mantém");
        rig.Sessions.ForAgent(Slug).Should().ContainSingle();
    }

    [Fact]
    public async Task ASessionRevokedAfterABatchRan_IsNeverResurrectedByTheNextClaim()
    {
        var rig = Rig.Declaring();
        var claim = rig.Claim();
        await rig.RunAsync(claim);
        rig.Sessions.TakeOwned(claim.SessionId, Alice);
        rig.Gateway.Sent.Clear();

        await rig.RunAsync(claim);

        rig.Confirmed.Should().BeEmpty();
        rig.Closer.Closed.Should().Equal([(claim.SessionId, Alice, PcRtcCloseV1BodyReason.Revoked)]);
    }

    [Fact]
    public async Task TwoValidClaimsForTheSamePc_KeepTheFirstAndReplaceTheSecond()
    {
        var rig = Rig.Declaring();
        var first = rig.Claim();
        var second = rig.Claim();

        await rig.RunAsync(first, second);

        rig.Confirmed.Should().Equal(first.SessionId);
        rig.Closer.Closed.Should().Equal([(second.SessionId, Alice, PcRtcCloseV1BodyReason.Replaced)]);
    }

    [Fact]
    public async Task WhenTheCloserFails_NoConfirmationGoesOut()
    {
        var rig = Rig.Declaring();
        var failing = new PcRtcReconciler(
            rig.Authority, rig.Families, rig.Gateway, rig.Sessions, new FakeCloser(rig.Sessions, fails: true), rig.Tickets, rig.DeviceStates, rig.Time,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<PcRtcReconciler>.Instance);
        var good = rig.Claim();
        var bad = new PcRtcClaim(Guid.CreateVersion7(), "lixo");

        var act = () => failing.ReconcileAsync(Slug, [good, bad], CancellationToken.None);

        await act.Should().ThrowAsync<InvalidOperationException>();
        rig.Confirmed.Should().BeEmpty("falhando no meio, o agente fecha o canal pelo prazo dele");
    }

    // ---- a regra de fechamento ----

    [Fact]
    public void CloseReasonFor_AgreesWithTheRuleForEveryPairOfScopeSets()
    {
        foreach (var scopes in AllScopes)
        {
            foreach (var valid in AllScopes)
            {
                var kept = valid & scopes;
                PcRtcCloseV1BodyReason? expected = kept == scopes ? null : kept == PcRtcScopes.None ? PcRtcCloseV1BodyReason.Revoked : PcRtcCloseV1BodyReason.Rescoped;

                PcRtcReconciler.CloseReasonFor(scopes, valid).Should().Be(expected, $"pedido {scopes}, vale {valid}");
            }
        }
    }

    [Fact]
    public void ASessionThatAskedForNothing_IsNeverClosed_WhateverStillHolds()
    {
        foreach (var valid in AllScopes)
        {
            PcRtcReconciler.CloseReasonFor(PcRtcScopes.None, valid).Should().BeNull();
        }
    }

    [Fact]
    public void BitsOutsideTheKnownScopes_DoNotKeepAChannelAlive()
    {
        var unknown = (PcRtcScopes)8;

        PcRtcReconciler.CloseReasonFor(PcRtcScopes.Pc, unknown).Should().Be(PcRtcCloseV1BodyReason.Revoked);
        PcRtcReconciler.CloseReasonFor(PcRtcScopes.Pc | PcRtcScopes.Tv, unknown | PcRtcScopes.Tv).Should().Be(PcRtcCloseV1BodyReason.Rescoped);
    }
}
