using AwesomeAssertions;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>The rules of a PC received from a family that need no database (ADR 0058).</summary>
public sealed class PcFamilyUnitTests
{
    private const PcMemberScopes ControlAndScreen = PcMemberScopes.Control | PcMemberScopes.Screen;

    private static readonly DateTimeOffset T0 = DateTimeOffset.UnixEpoch;
    private static readonly Guid User = Guid.NewGuid();
    private static readonly Guid Holder = Guid.NewGuid();
    private static readonly Guid Pc = Guid.NewGuid();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PcAgentRow Row(PcMemberScopes held, PcMemberScopes fromFamily, DateTimeOffset? until) =>
        new(Pc, "pc-da-alice", Holder, T0, "PC de Alice", held, "Alice", new PcFamilyShare(fromFamily, until));

    [Fact]
    public void WhatIsReceived_IsOnlyOfItsHolder_OfThatPc_AndWithScopesOfAPc()
    {
        ReceivedAccess[] received =
        [
            new(Holder, null, [ShareScopes.Control], T0.AddHours(1)),
            new(Holder, Pc, [ShareScopes.Screen, ShareScopes.Launch], T0.AddHours(1)),
        ];

        PcFamily.In(received, Pc, Holder).Should().Be(new PcFamilyShare(ControlAndScreen, T0.AddHours(1)));
        PcFamily.In(received, Guid.NewGuid(), Holder).Should().Be(new PcFamilyShare(PcMemberScopes.Control, T0.AddHours(1)));
        PcFamily.In(received, Pc, Guid.NewGuid()).Should().BeNull("the PC changed holder");
        PcFamily.In([new(Holder, null, [ShareScopes.Launch], null)], Pc, Holder).Should().BeNull();
    }

    [Fact]
    public void AtItsEnd_ARowKeepsOnlyWhatCameByTheLink()
    {
        var until = T0.AddMinutes(1);
        var received = Row(ControlAndScreen, ControlAndScreen, until);
        var both = Row(ControlAndScreen, PcMemberScopes.Screen, until);

        received.At(until.AddTicks(-1)).Should().BeSameAs(received);
        received.At(until).Should().BeNull();
        both.At(until)!.Shared.Should().Be(PcMemberScopes.Control);
        both.At(until)!.At(until.AddDays(1))!.Shared.Should().Be(PcMemberScopes.Control);
        Row(ControlAndScreen, ControlAndScreen, null).At(DateTimeOffset.MaxValue).Should().NotBeNull();
    }

    [Fact]
    public async Task TheNamesOfTheOwners_AreAskedOnceForEachReading_AndDoNotExtendIt()
    {
        var time = new FakeTimeProvider(T0);
        var cache = new PcTargetCache(time);
        PcAgentRow[] read = [Row(ControlAndScreen, ControlAndScreen, null) with { OwnerName = null }];
        cache.Set(User, read);
        var accounts = new Nameless();
        var resolver = new PcAgentResolver(null!, new Connected(), cache, time: time, accounts: accounts);

        time.Advance(PcTargetCache.Lifetime - TimeSpan.FromSeconds(1));
        (await resolver.CandidatesAsync(User, Ct)).Should().ContainSingle().Which.OwnerName.Should().BeNull();
        await resolver.CandidatesAsync(User, Ct);

        accounts.Asked.Should().Be(1);
        time.Advance(TimeSpan.FromSeconds(1));
        cache.TryGet(User, out _).Should().BeFalse("the list is as old as its reading, not as the names");

        cache.Set(User, read);
        await resolver.CandidatesAsync(User, Ct);
        accounts.Asked.Should().Be(2, "it is another reading");
    }

    [Theory]
    [InlineData(60, true)]
    [InlineData(61, false)]
    [InlineData(null, true)]
    public async Task AChannelThatWouldOutliveTheAccess_DoesNotCarryThePc(int? livesSeconds, bool carried)
    {
        var time = new FakeTimeProvider(T0);
        var cache = new PcTargetCache(time);
        cache.Set(User, [Row(PcMemberScopes.Control, PcMemberScopes.Control, T0.AddSeconds(60))]);
        var resolver = new PcAgentResolver(null!, new Connected(), cache, time: time);

        (await PcRtcRights.StillValidAsync(
            resolver, new Grants(), null, User, PcRtcScopes.Pc, null, "pc-da-alice", Ct,
            livesSeconds is { } seconds ? T0.AddSeconds(seconds) : null)).Should().Be(carried ? PcRtcScopes.Pc : PcRtcScopes.None);
    }

    [Theory]
    [InlineData(PcMemberScopes.Screen, true)]
    [InlineData(PcMemberScopes.Control, false)]
    public async Task TheReceivedPermissionOfTheScreen_ServesOnlyTheReceivedScreen(PcMemberScopes fromFamily, bool sees)
    {
        var pc = new PcTarget(Pc, "pc-da-alice", true, [], T0, Shared: ControlAndScreen, Family: new PcFamilyShare(fromFamily, null));

        (await PcRtcRights.SeesTheScreenAsync(new Grants(), User, pc, Ct)).Should().Be(sees);
        (await PcRtcRights.SeesTheScreenAsync(new Grants(), User, pc with { Shared = null, Family = null }, Ct)).Should().BeFalse();
    }

    /// <summary>Everything is received and nothing is stored in the account.</summary>
    private sealed class Grants : IAccessGrants
    {
        public Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default) => Task.FromResult(true);

        public Task<bool> HasOwnAsync(Guid userId, string permission, CancellationToken cancellationToken = default) => Task.FromResult(false);

        public Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<string>>([]);
    }

    /// <summary>No owner has a name to show.</summary>
    private sealed class Nameless : IAccountDirectory
    {
        public int Asked { get; private set; }

        public Task<IReadOnlyList<AccountName>> WithPermissionAsync(string permission, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<IReadOnlyList<AccountName>> NamesAsync(IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken = default)
        {
            Asked++;
            return Task.FromResult<IReadOnlyList<AccountName>>([]);
        }
    }

    private sealed class Connected : IAgentPresenceReader
    {
        public AgentPresenceInfo? Get(string agentId) => new(agentId, true, T0, "1.0", [PcMessages.Capability], T0, HelloAt: T0);

        public IReadOnlyList<AgentPresenceInfo> All() => [];

        public TimeSpan ReconnectGrace => TimeSpan.Zero;

        public DateTimeOffset? OfflineSince(string agentId) => null;
    }
}
