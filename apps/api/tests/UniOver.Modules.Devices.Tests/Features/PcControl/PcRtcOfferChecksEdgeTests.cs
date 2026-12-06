using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os casos de borda das conferências do agente escolhido para a oferta do canal direto.</summary>
public sealed class PcRtcOfferChecksEdgeTests
{
    private static readonly Guid TvId = Guid.Parse("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e22");
    private static readonly PcOrigin WithDevice = new("op-12345678", "dev-1", "Browser");
    private static readonly PcOrigin NoDevice = new("op-12345678", null, "Browser");

    private static PcTarget Target(bool connected = true, bool hello = true, params string[] caps) =>
        new(Guid.NewGuid(), "pc-1", connected, caps, hello ? DateTimeOffset.UnixEpoch : null);

    private static string? NoRefusal(string slug, string device) => null;

    private static string? FailIfCalled(string slug, string device) =>
        throw new InvalidOperationException("A aprovação do aparelho não devia ser consultada.");

    [Fact]
    public void NullTarget_Throws()
    {
        var act = () => PcRtcOfferChecks.Check(null!, PcRtcScopes.Pc, null, false, WithDevice, NoRefusal);
        act.Should().Throw<ArgumentNullException>().WithParameterName("target");
    }

    [Fact]
    public void NullOrigin_Throws()
    {
        var act = () => PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, null!, NoRefusal);
        act.Should().Throw<ArgumentNullException>().WithParameterName("origin");
    }

    [Fact]
    public void NullDeviceRefusalCallback_Throws()
    {
        var act = () => PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, null!);
        act.Should().Throw<ArgumentNullException>().WithParameterName("deviceRefusalFor");
    }

    [Fact]
    public void OfflineAgent_WinsOverMissingDirectCapability()
    {
        var r = PcRtcOfferChecks.Check(Target(false, false), PcRtcScopes.Pc, null, false, WithDevice, FailIfCalled);
        r.Reason.Should().Be("agent_offline");
        r.Problem.Should().NotBeNull();
        r.WithPc.Should().BeFalse();
    }

    [Fact]
    public void Refusal_KeepsTheScopesAndTvIdAsOffered()
    {
        var r = PcRtcOfferChecks.Check(Target(false, true), PcRtcScopes.Pc | PcRtcScopes.Tv, TvId, false, WithDevice, NoRefusal);
        r.IsRefused.Should().BeTrue();
        r.Granted.Should().Be(PcRtcScopes.Pc | PcRtcScopes.Tv);
        r.TvId.Should().Be(TvId);
    }

    [Fact]
    public void AgentWithHelloButNoCapabilities_IsDirectUnsupported()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true), PcRtcScopes.Pc, null, false, WithDevice, NoRefusal);
        r.Reason.Should().Be("direct_unsupported");
    }

    [Fact]
    public void CapabilityWithoutHello_IsNotEnough()
    {
        PcRtcOfferChecks.OffersDirect(Target(true, false, PcMessages.RtcCapability)).Should().BeFalse();
    }

    [Fact]
    public void HelloWithoutRtcCapability_DoesNotOfferDirect()
    {
        PcRtcOfferChecks.OffersDirect(Target(true, true, PcMessages.TvRtcCapability, PcMessages.ScreenRtcCapability)).Should().BeFalse();
    }

    [Fact]
    public void HelloWithRtcCapability_OffersDirect()
    {
        PcRtcOfferChecks.OffersDirect(Target(true, true, PcMessages.RtcCapability)).Should().BeTrue();
    }

    [Fact]
    public void CapabilityMatchIsCaseSensitive()
    {
        var upper = PcMessages.RtcCapability.ToUpperInvariant();
        PcRtcOfferChecks.OffersDirect(Target(true, true, upper)).Should().BeFalse();
    }

    [Fact]
    public void DirectUnsupported_WinsOverScreenUnsupported()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.ScreenRtcCapability), PcRtcScopes.Screen, null, true, WithDevice, FailIfCalled);
        r.Reason.Should().Be("direct_unsupported");
    }

    [Fact]
    public void ScreenCapabilityWithoutScreenOffer_IsIgnored()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, NoRefusal);
        r.IsRefused.Should().BeFalse();
    }

    [Fact]
    public void ScreenWithoutDeviceId_IsRefusedBeforeTheDeviceCapability()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability);
        PcRtcOfferChecks.Check(t, PcRtcScopes.Screen, null, true, NoDevice, FailIfCalled).Reason.Should().Be("device_id_missing");
    }

    [Fact]
    public void ScreenWithAllFacts_PassesWithPc()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability, PcMessages.DeviceCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Screen, null, true, WithDevice, NoRefusal);
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Screen);
        r.WithPc.Should().BeTrue();
    }

    [Fact]
    public void ScreenDeviceRefusal_IsRefusedWithTheDeviceReason()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability, PcMessages.DeviceCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Screen, null, true, WithDevice, (_, _) => "device_denied");
        r.IsRefused.Should().BeTrue();
        r.Reason.Should().Be("device_denied");
        r.Granted.Should().Be(PcRtcScopes.Screen);
    }

    [Fact]
    public void ScreenWithTvAndRefusal_DropsOnlyPcFlag()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability, PcMessages.DeviceCapability, PcMessages.TvRtcCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Screen | PcRtcScopes.Tv, TvId, true, WithDevice, (_, _) => "device_pending");
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Screen | PcRtcScopes.Tv);
        r.TvId.Should().Be(TvId);
        r.WithPc.Should().BeFalse();
    }

    [Fact]
    public void ScreenWithUnsupportedTv_DropsTheTvAndKeepsTheScreen()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.ScreenRtcCapability, PcMessages.DeviceCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Screen | PcRtcScopes.Tv, TvId, true, WithDevice, NoRefusal);
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Screen);
        r.TvId.Should().BeNull();
        r.WithPc.Should().BeTrue();
    }

    [Fact]
    public void TvOnlyWithCapability_PassesWithoutConsultingTheDeviceApproval()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.TvRtcCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Tv, TvId, false, WithDevice, FailIfCalled);
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Tv);
        r.TvId.Should().Be(TvId);
        r.WithPc.Should().BeFalse();
    }

    [Fact]
    public void TvOnlyUnsupported_ReturnsNoneWithoutTvIdAndNoReason()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Tv, TvId, false, WithDevice, FailIfCalled);
        r.IsRefused.Should().BeTrue();
        r.Granted.Should().Be(PcRtcScopes.None);
        r.TvId.Should().BeNull();
        r.WithPc.Should().BeFalse();
        r.Reason.Should().BeNull();
    }

    [Fact]
    public void NoScopesAtAll_PassesAsEmptyWithoutPc()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.None, null, false, WithDevice, FailIfCalled);
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.None);
        r.WithPc.Should().BeFalse();
    }

    [Fact]
    public void PcWithoutDeviceId_SkipsTheDeviceApproval()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, NoDevice, FailIfCalled);
        r.IsRefused.Should().BeFalse();
        r.WithPc.Should().BeTrue();
    }

    [Fact]
    public void DeviceApproval_ReceivesTheAgentSlugAndTheDeviceId()
    {
        string? seenSlug = null;
        string? seenDevice = null;
        var calls = 0;
        PcRtcOfferChecks.Check(
            Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice,
            (slug, device) =>
            {
                calls++;
                (seenSlug, seenDevice) = (slug, device);
                return null;
            });
        calls.Should().Be(1);
        (seenSlug, seenDevice).Should().Be(("pc-1", "dev-1"));
    }

    [Fact]
    public void EmptyRefusalReason_IsStillARefusal()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, (_, _) => "");
        r.IsRefused.Should().BeTrue();
        r.Reason.Should().BeEmpty();
    }

    [Fact]
    public void PcAndTvWithCapabilityAndNoRefusal_KeepsEverything()
    {
        var t = Target(true, true, PcMessages.RtcCapability, PcMessages.TvRtcCapability);
        var r = PcRtcOfferChecks.Check(t, PcRtcScopes.Pc | PcRtcScopes.Tv, TvId, false, WithDevice, NoRefusal);
        r.IsRefused.Should().BeFalse();
        r.Granted.Should().Be(PcRtcScopes.Pc | PcRtcScopes.Tv);
        r.TvId.Should().Be(TvId);
        r.WithPc.Should().BeTrue();
        r.Problem.Should().BeNull();
        r.Reason.Should().BeNull();
    }

    [Fact]
    public void DeviceRefusalWithPcOnly_KeepsGrantedAndMarksNoPc()
    {
        var r = PcRtcOfferChecks.Check(Target(true, true, PcMessages.RtcCapability), PcRtcScopes.Pc, null, false, WithDevice, (_, _) => "device_pending");
        r.Granted.Should().Be(PcRtcScopes.Pc);
        r.WithPc.Should().BeFalse();
        r.Problem.Should().NotBeNull();
    }
}
