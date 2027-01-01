using AwesomeAssertions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: a tecla e a escolha entre as versões do contrato.</summary>
public sealed class PcMessagesEdgeKeyTests
{
    // ---- tecla ----

    [Fact]
    public void KeyFitsV1_ThePlainPress_IsTrue_WithNullOrExplicitDefaults()
    {
        PcMessages.KeyFitsV1(new PcKeyRequest("ENTER", null)).Should().BeTrue();
        PcMessages.KeyFitsV1(new PcKeyRequest("ENTER", [], Repeat: 1, Action: "PRESS")).Should().BeTrue();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(2)]
    [InlineData(-1)]
    [InlineData(50)]
    public void KeyFitsV1_AnyRepeatOtherThanOne_NeedsV2(int repeat) =>
        PcMessages.KeyFitsV1(new PcKeyRequest("ENTER", null, Repeat: repeat)).Should().BeFalse();

    [Theory]
    [InlineData("DOWN")]
    [InlineData("UP")]
    public void KeyFitsV1_HoldingOrReleasing_NeedsV2(string action) =>
        PcMessages.KeyFitsV1(new PcKeyRequest("ENTER", null, Action: action)).Should().BeFalse();

    [Fact]
    public void KeyFitsV1_AV2OnlyKey_NeedsV2() =>
        PcMessages.KeyFitsV1(new PcKeyRequest("CTRL", null)).Should().BeFalse();

    [Fact]
    public void KeyFitsV1_WithAnUnknownAction_Fails() =>
        FluentActions.Invoking(() => PcMessages.KeyFitsV1(new PcKeyRequest("ENTER", null, Action: "HOLD"))).Should().Throw<KeyNotFoundException>();

    [Fact]
    public void KeyFitsV1_WithANullKey_Fails() =>
        FluentActions.Invoking(() => PcMessages.KeyFitsV1(new PcKeyRequest(null, null))).Should().Throw<ArgumentNullException>();

    [Fact]
    public void KeyFor_AV1Request_KeepsModifiersOnlyWhenThereAreSome()
    {
        var plain = PcMessages.KeyFor(new PcKeyRequest("ENTER", []));
        var combo = PcMessages.KeyFor(new PcKeyRequest("A", ["CTRL", "SHIFT"]));

        plain.Type.Should().Be("pc.key.v1");
        plain.Body.TryGetProperty("modifiers", out _).Should().BeFalse();
        combo.Type.Should().Be("pc.key.v1");
        combo.Body.GetProperty("modifiers").GetArrayLength().Should().Be(2);
        plain.Delivery.Should().Be(AgentDelivery.Immediate);
    }

    [Fact]
    public void KeyFor_ARepeat_IsV2_WithTheCount_AndWithoutTheDefaultAction()
    {
        var message = PcMessages.KeyFor(new PcKeyRequest("ENTER", null, Repeat: 50));

        message.Type.Should().Be("pc.key.v2");
        message.Body.GetProperty("repeat").GetInt32().Should().Be(50);
        message.Body.TryGetProperty("action", out _).Should().BeFalse();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-3)]
    public void KeyFor_ANonPositiveRepeat_IsV2_ButTheCountIsNotSent(int repeat)
    {
        var message = PcMessages.KeyFor(new PcKeyRequest("ENTER", null, Repeat: repeat));

        message.Type.Should().Be("pc.key.v2");
        message.Body.TryGetProperty("repeat", out _).Should().BeFalse();
    }

    [Fact]
    public void KeyFor_HoldingAModifier_SendsTheActionAndNoRepeat()
    {
        var down = PcMessages.KeyFor(new PcKeyRequest("CTRL", null, Action: "DOWN"));
        var up = PcMessages.KeyFor(new PcKeyRequest("CTRL", null, Action: "UP"));

        down.Type.Should().Be("pc.key.v2");
        down.Body.GetProperty("action").GetString().Should().Be("DOWN");
        up.Body.GetProperty("action").GetString().Should().Be("UP");
        down.Body.TryGetProperty("repeat", out _).Should().BeFalse();
    }

    [Fact]
    public void KeyFor_AV2Only_ModifierOnAV1Key_ForcesNothing_ButTheV2KeyWithAModifierIsAccepted()
    {
        var message = PcMessages.KeyFor(new PcKeyRequest("WIN", ["SHIFT"]));

        message.Type.Should().Be("pc.key.v2");
        message.Body.GetProperty("modifiers").GetArrayLength().Should().Be(1);
    }

    [Fact]
    public void KeyFor_WithAnUnknownModifier_FailsWithKeyNotFound() =>
        FluentActions.Invoking(() => PcMessages.KeyFor(new PcKeyRequest("A", ["ALTGR"]))).Should().Throw<KeyNotFoundException>();

    [Fact]
    public void KeyFor_WithAnUnknownKey_FailsInBothVersions()
    {
        FluentActions.Invoking(() => PcMessages.KeyFor(new PcKeyRequest("NOPE", null))).Should().Throw<KeyNotFoundException>();
        FluentActions.Invoking(() => PcMessages.KeyFor(new PcKeyRequest("NOPE", null, Repeat: 2))).Should().Throw<KeyNotFoundException>();
    }

    [Fact]
    public void KeyFor_DoesNotCarryTheTarget_BecauseItIsAddedByWithTarget()
    {
        var message = PcMessages.KeyFor(new PcKeyRequest("ENTER", null, Target: "vlc"));

        message.Body.TryGetProperty("target", out _).Should().BeFalse();
    }
}
