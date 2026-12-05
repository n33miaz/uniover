using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>As conferências do agente escolhido para a oferta do canal direto.</summary>
public sealed class PcRtcOfferChecksTests
{
    private static readonly Guid TvId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");
    private static readonly PcOrigin WithDevice = new("op-12345678", "dev-1", "Browser");
    private static readonly PcOrigin NoDevice = new("op-12345678", null, "Browser");

    private static PcTarget Target(bool connected = true, bool hello = true, params string[] caps) =>
        new(Guid.NewGuid(), "pc-1", connected, caps, hello ? DateTimeOffset.UnixEpoch : null);

    private static string? NoRefusal(string slug, string device) => null;

    [Fact]
    public void OfflineAgent_IsRefusedWithAgentOffline()
    {
        var r = PcRtcOfferChecks.Check(Target(false, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, NoRefusal);
        r.IsRefused.Should().BeTrue();
        r.Reason.Should().Be("agent_offline");
    }

    [Fact]
    public void AgentWithoutHello_IsRefusedWithDirectUnsupported()
    {
        var r = PcRtcOfferChecks.Check(Target(true, false, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, NoRefusal);
        r.Reason.Should().Be("direct_unsupported");
    }

    [Fact]
    public void ScreenWithoutCapability_IsRefused()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Screen, null, true, WithDevice, NoRefusal);
        r.Reason.Should().Be("screen_unsupported");
    }

    [Fact]
    public void ScreenWithoutDeviceId_IsRefused()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability, PcMessages.DeviceCapability);
        PcRtcOfferChecks.Check(t, PcRtcScopes.Screen, null, true, NoDevice, NoRefusal).Reason.Should().Be("device_id_missing");
    }

    [Fact]
    public void ScreenWithoutDeviceCapability_IsRefused()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability);
        PcRtcOfferChecks.Check(t, PcRtcScopes.Screen, null, true, WithDevice, NoRefusal).Reason.Should().Be("device_approval_unsupported");
    }

    [Fact]
    public void TvOnlyWithoutTvCapability_IsRefusedWithoutReason()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Tv, TvId, false, NoDevice, NoRefusal);
        r.IsRefused.Should().BeTrue();
        r.Reason.Should().BeNull();
    }

    [Fact]
    public void PcAndTvWithoutTvCapability_DropsTheTv()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc | PcRtcScopes.Tv, TvId, false, NoDevice, NoRefusal);
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Pc);
        r.TvId.Should().BeNull();
        r.WithPc.Should().BeTrue();
    }

    [Fact]
    public void DeviceRefusalWithPcOnly_IsRefusedWithTheDeviceReason()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, (_, _) => "device_pending");
        r.IsRefused.Should().BeTrue();
        r.Reason.Should().Be("device_pending");
    }

    [Fact]
    public void DeviceRefusalWithPcAndTv_KeepsOnlyTheTv()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.TvRtcCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Pc | PcRtcScopes.Tv, TvId, false, WithDevice, (_, _) => "device_pending");
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Tv);
        r.TvId.Should().Be(TvId);
        r.WithPc.Should().BeFalse();
    }

    [Fact]
    public void ValidPcOffer_PassesUnchanged()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, NoRefusal);
        r.IsRefused.Should().BeFalse();
        (r.Granted, r.WithPc).Should().Be((PcRtcScopes.Pc, true));
    }
}
