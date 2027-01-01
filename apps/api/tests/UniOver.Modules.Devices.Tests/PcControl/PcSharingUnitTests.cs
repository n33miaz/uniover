using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.PcSharing;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>The rules of a PC shared by link that need no database (ADR 0050).</summary>
public sealed class PcSharingUnitTests
{
    private static readonly DateTimeOffset T0 = DateTimeOffset.UnixEpoch;
    private static readonly Guid User = Guid.NewGuid();
    private static readonly Guid Owner = Guid.NewGuid();
    private static readonly Guid SharedPc = Guid.NewGuid();
    private static readonly Guid OwnPc = Guid.NewGuid();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PcAgentRow Shared(PcMemberScopes scopes) => new(SharedPc, "pc-da-alice", Owner, T0, "PC de Alice", scopes, "Alice");

    private static PcAgentRow Own() => new(OwnPc, "pc-do-bruno", User, T0.AddDays(1), "PC de Bruno");

    private static PcAgentResolver Resolver(object[] metadata, params PcAgentRow[] rows)
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        cache.Set(User, rows);
        var http = new DefaultHttpContext();
        http.SetEndpoint(new Endpoint(null, new EndpointMetadataCollection(metadata), "rota"));
        return new PcAgentResolver(null!, new EveryPresence(), cache, accessor: new HttpContextAccessor { HttpContext = http });
    }

    private static int? StatusOf(IResult result) => (result as IStatusCodeHttpResult)?.StatusCode;

    [Fact]
    public async Task ARouteThatSaidNothing_IsRefusedToAMemberWithEveryScope_AndServesTheOwner()
    {
        var member = Resolver([], Shared(PcMemberScopes.All));
        (await member.ResolveAsync(User, Ct)).Should().BeNull();
        StatusOf(member.Missing()).Should().Be(StatusCodes.Status403Forbidden);

        (await Resolver([], Own()).ResolveAsync(User, Ct))!.AgentId.Should().Be(OwnPc);
    }

    [Theory]
    [InlineData(PcMemberScopes.Control, PcMemberScopes.Control, true)]
    [InlineData(PcMemberScopes.Control, PcMemberScopes.Power, false)]
    [InlineData(PcMemberScopes.Control | PcMemberScopes.Screen, PcMemberScopes.Screen, true)]
    [InlineData(PcMemberScopes.Control | PcMemberScopes.Screen, PcMemberScopes.Power, false)]
    [InlineData(PcMemberScopes.All, PcMemberScopes.Power, true)]
    [InlineData(PcMemberScopes.All, PcMemberScopes.None, false)]
    public async Task ARoute_ServesAMemberOnlyWithTheScopeItAsksFor(PcMemberScopes held, PcMemberScopes asked, bool served)
    {
        var resolver = Resolver([new PcMemberAccess(asked)], Shared(held));

        ((await resolver.ResolveAsync(User, Ct)) is not null).Should().Be(served);
        (await resolver.IsRefusedAsync(User, Ct)).Should().Be(!served);
    }

    [Fact]
    public async Task OutsideARequest_ASharedPcIsNeverChosen()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        cache.Set(User, [Shared(PcMemberScopes.All)]);

        (await new PcAgentResolver(null!, new EveryPresence(), cache).ResolveAsync(User, Ct)).Should().BeNull();
    }

    [Fact]
    public async Task WithoutAName_TheOwnPcWins_AndWithoutTheControlOnItNoneServes()
    {
        var control = new PcMemberAccess(PcMemberScopes.Control);
        (await Resolver([control], Shared(PcMemberScopes.All), Own()).ResolveAsync(User, Ct))!.AgentId.Should().Be(OwnPc);

        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        cache.Set(User, [Shared(PcMemberScopes.All), Own()]);
        var http = new DefaultHttpContext();
        http.SetEndpoint(new Endpoint(null, new EndpointMetadataCollection(control), "rota"));
        var resolver = new PcAgentResolver(
            null!, new EveryPresence("pc-do-bruno"), cache, accessor: new HttpContextAccessor { HttpContext = http });
        (await resolver.ResolveAsync(User, Ct)).Should().BeNull("the command was meant for a PC of the person, which has the control off");
        StatusOf(resolver.Missing()).Should().Be(StatusCodes.Status409Conflict);
        resolver.UseOnly(SharedPc);
        (await resolver.ResolveAsync(User, Ct))!.AgentId.Should().Be(SharedPc);
    }

    [Theory]
    [InlineData(PcMemberScopes.Control, 1)]
    [InlineData(PcMemberScopes.Control | PcMemberScopes.Screen, 9)]
    [InlineData(PcMemberScopes.All, 9)]
    public async Task ADirectChannelInASharedPc_KeepsOnlyWhatIsInTheScopes_AndNeverTheFiles(PcMemberScopes held, int expected)
    {
        var valid = await PcRtcRights.StillValidAsync(
            Resolver([], Shared(held)), new EveryGrant(), null, User, PcRtcScopes.Pc | PcRtcScopes.Screen | PcRtcScopes.Files, null, "pc-da-alice", Ct);

        valid.Should().Be((PcRtcScopes)expected);
    }

    [Fact]
    public void AReadingThatStartedBeforeTheAccessEnded_DoesNotBringItBack()
    {
        var cache = new PcTargetCache(new FakeTimeProvider(T0));
        var readAt = cache.Changes;
        cache.Forget(User);

        cache.Set(User, [Shared(PcMemberScopes.All)], readAt);

        cache.TryGet(User, out _).Should().BeFalse();
        cache.Set(User, [Shared(PcMemberScopes.All)], cache.Changes);
        cache.TryGet(User, out _).Should().BeTrue();
    }

    [Theory]
    [InlineData("control", PcMemberScopes.Control)]
    [InlineData("", PcMemberScopes.Control)]
    [InlineData("power,screen", PcMemberScopes.All)]
    [InlineData("files", null)]
    [InlineData("control,CONTROL", null)]
    public void TheControlAlwaysComes_AndAnUnknownNameRefusesTheWholeList(string names, PcMemberScopes? expected) =>
        PcMemberScopeNames.Parse(names.Length == 0 ? [] : names.Split(',')).Should().Be(expected);

    [Fact]
    public void WhatIsHeld_IsReleasedFromTheSameDevice_Once_AndWhatWasReleasedIsForgotten()
    {
        var held = new PcHeldInputs();
        held.Observe(User, SharedPc, "pc-da-alice", Key("ALT", "DOWN")).Should().BeTrue();
        held.Observe(User, SharedPc, "pc-da-alice", Key("SHIFT", "DOWN")).Should().BeTrue();
        held.Observe(User, SharedPc, "pc-da-alice", Key("SHIFT", "UP")).Should().BeFalse();
        held.Releasing(User, SharedPc, Key("SHIFT", "UP"))!.Invoke();
        var late = held.Releasing(User, SharedPc, Key("ALT", "UP"))!;
        held.Observe(User, SharedPc, "pc-da-alice", Key("ALT", "DOWN"));
        late();
        held.Observe(User, SharedPc, "pc-da-alice", PcMessages.ClickFor(new PcClickRequest("LEFT", "DOWN"))).Should().BeTrue();
        held.Observe(User, SharedPc, "pc-da-alice", PcMessages.ClickFor(new PcClickRequest("RIGHT", null))).Should().BeFalse();
        held.Observe(User, SharedPc, "pc-da-alice", PcMessages.Pointer(1, 1, 0, 0)).Should().BeFalse();
        held.Take(Owner).Should().BeEmpty();
        held.Take(User, OwnPc).Should().BeEmpty();

        var released = held.Take(User, SharedPc);

        released.Select(r => r.Release.Type).Should().BeEquivalentTo("pc.key.v2", "pc.click.v1");
        released.Should().OnlyContain(r => r.Slug == "pc-da-alice" && r.Release.Body.GetProperty("action").GetString() == "UP");
        released.Single(r => r.Release.Type == "pc.key.v2").Release.DeviceId.Should().Be("aparelho");
        held.Take(User, SharedPc).Should().BeEmpty();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void TheReleaseSaysWhoPressed(bool isOwner)
    {
        var held = new PcHeldInputs();
        held.Observe(User, OwnPc, "pc", PcMessages.WithOwner(Key("ALT", "DOWN"), isOwner, T0, [PcMessages.OwnerCapability]));

        held.Take(User, OwnPc).Should().ContainSingle().Which.Release.Body.TryGetProperty("owner", out _).Should().Be(isOwner);
    }

    [Fact]
    public void WhatWasHeldInAPcThatDropped_IsForgotten()
    {
        var held = new PcHeldInputs();
        held.Observe(User, SharedPc, "pc-da-alice", Key("ALT", "DOWN"));

        held.OnPresenceChanged(new AgentPresenceInfo("pc-da-alice", false, null, "1.0", [], T0));

        held.TakeOfPc(SharedPc).Should().BeEmpty();
    }

    [Theory]
    [InlineData(48, 30, true)]
    [InlineData(48, 1, false)]
    [InlineData(0, 30, false)]
    public void TheRetentionIsNeverShorterThanTheLifeOfALink(int hours, int days, bool valid) =>
        PcSharingOptions.IsValid(new PcSharingOptions { LinkHours = hours, RetentionDays = days }).Should().Be(valid);

    [Fact]
    public void AMemberWhoWasNeverRemoved_IsAdmittedByAnyLink()
    {
        var member = PcMember.Create(SharedPc, User, PcMemberScopes.Control, Owner, T0.AddHours(1));

        member.Admits(T0).Should().BeTrue();
        member.Accept(PcMemberScopes.Screen, Owner, T0.AddHours(2));
        member.Admits(T0).Should().BeTrue();
        member.Scopes.Should().Be(PcMemberScopes.Control | PcMemberScopes.Screen);
        member.AddedAt.Should().Be(T0.AddHours(1));
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, false)]
    [InlineData(1, true)]
    public void OnlyALinkNewerThanTheRemoval_IsAdmitted_BeforeAndAfterTheAccessComesBack(int secondsAfterRemoval, bool admitted)
    {
        var removedAt = T0.AddHours(1);
        var link = removedAt.AddSeconds(secondsAfterRemoval);
        var member = PcMember.Create(SharedPc, User, PcMemberScopes.All, Owner, T0);

        member.Remove(removedAt);
        member.Admits(link).Should().Be(admitted);

        member.Accept(PcMemberScopes.Screen, Owner, removedAt.AddHours(1));
        member.RemovedAt.Should().BeNull();
        member.AddedAt.Should().Be(removedAt.AddHours(1));
        member.Scopes.Should().Be(PcMemberScopes.Control | PcMemberScopes.Screen, "the access starts again with only what the new link gives");
        member.Admits(link).Should().Be(admitted, "restoring the access does not forget the removal");
    }

    [Fact]
    public void EachRemoval_MovesTheBoundaryForward_AndNeverBack()
    {
        var member = PcMember.Create(SharedPc, User, PcMemberScopes.Control, Owner, T0);
        member.Remove(T0.AddHours(1));
        member.Accept(PcMemberScopes.Control, Owner, T0.AddHours(2));
        member.Remove(T0.AddHours(3));
        member.Accept(PcMemberScopes.Control, Owner, T0.AddHours(4));

        member.Admits(T0.AddHours(3)).Should().BeFalse();
        member.Admits(T0.AddHours(3).AddTicks(1)).Should().BeTrue();

        member.Remove(T0.AddHours(2));
        member.Accept(PcMemberScopes.Control, Owner, T0.AddHours(5));
        member.Admits(T0.AddHours(3)).Should().BeFalse("a clock that went back does not reopen an older link");
    }

    private static OutboundMessage Key(string key, string action) =>
        PcMessages.KeyFor(new PcKeyRequest(key, null, null, action)) with { DeviceId = "aparelho" };

    private sealed class EveryGrant : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) => Task.FromResult(true);

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([]);
    }

    private sealed class EveryPresence(string? withoutControl = null) : IAgentPresenceReader
    {
        public AgentPresenceInfo? Get(string agentId) => new(
            agentId, true, T0, "1.0", agentId == withoutControl ? [] : [PcMessages.Capability], T0, HelloAt: T0);

        public IReadOnlyList<AgentPresenceInfo> All() => [];

        public TimeSpan ReconnectGrace => TimeSpan.Zero;

        public DateTimeOffset? OfflineSince(string agentId) => null;
    }
}
