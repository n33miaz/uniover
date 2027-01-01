using AwesomeAssertions;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed partial class PcRtcScopesTests
{
    // ---- what the offer grants and what stays valid ----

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
}
