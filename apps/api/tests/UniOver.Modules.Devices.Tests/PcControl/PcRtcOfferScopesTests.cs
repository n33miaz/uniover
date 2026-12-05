using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>As decisões puras de escopo da oferta do canal direto.</summary>
public sealed class PcRtcOfferScopesTests
{
    private static readonly Guid TvId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");

    [Fact]
    public void TvWithoutCapability_LeavesTheSetAndTheTvId()
    {
        var (granted, tvId) = PcRtcOfferScopes.WithoutUnsupportedTv(PcRtcScopes.Pc | PcRtcScopes.Tv, TvId, false);

        granted.Should().Be(PcRtcScopes.Pc);
        tvId.Should().BeNull();
    }

    [Fact]
    public void TvOnlyWithoutCapability_LeavesNothing()
    {
        var (granted, tvId) = PcRtcOfferScopes.WithoutUnsupportedTv(PcRtcScopes.Tv, TvId, false);

        granted.Should().Be(PcRtcScopes.None);
        tvId.Should().BeNull();
    }

    [Theory]
    [InlineData(3, true)]
    [InlineData(2, true)]
    [InlineData(1, false)]
    [InlineData(1, true)]
    [InlineData(8, false)]
    public void TvCapabilityNotNeeded_KeepsTheSetAndTheTvId(int raw, bool capability)
    {
        var scopes = (PcRtcScopes)raw;
        var (granted, tvId) = PcRtcOfferScopes.WithoutUnsupportedTv(scopes, TvId, capability);

        granted.Should().Be(scopes);
        tvId.Should().Be(TvId);
    }

    [Fact]
    public void DeviceRefusal_WithTv_DropsThePcAndKeepsTheTv()
    {
        var result = PcRtcOfferScopes.AfterDeviceRefusal(PcRtcScopes.Pc | PcRtcScopes.Tv, true);

        result.Should().Be((PcRtcScopes.Tv, false, false));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(8)]
    public void DeviceRefusal_WithoutTv_RefusesAndKeepsTheSet(int raw)
    {
        var scopes = (PcRtcScopes)raw;
        var result = PcRtcOfferScopes.AfterDeviceRefusal(scopes, true);

        result.Should().Be((scopes, true, true));
    }

    [Theory]
    [InlineData(null, "pc-casa", true)]
    [InlineData("pc-casa", "pc-casa", true)]
    [InlineData("pc-casa", "PC-CASA", false)]
    [InlineData("tv-sala", "pc-casa", false)]
    public void Pc_JoinsOnlyWithoutATargetOrTheSameAgent(string? targetSlug, string pcSlug, bool joins) =>
        PcRtcOfferScopes.PcJoinsTarget(targetSlug, pcSlug).Should().Be(joins);

    [Fact]
    public void ScreenReplacesThePcGrant()
    {
        PcRtcOfferScopes.PcGrant(true).Should().Be(PcRtcScopes.Screen);
        PcRtcOfferScopes.PcGrant(false).Should().Be(PcRtcScopes.Pc);
    }
}
