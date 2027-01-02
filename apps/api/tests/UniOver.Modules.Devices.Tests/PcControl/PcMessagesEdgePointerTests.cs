using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: ponteiro, zoom, volume, mídia e clique.</summary>
public sealed class PcMessagesEdgePointerTests
{
    // ---- ponteiro, zoom, volume, mídia ----

    [Fact]
    public void Pointer_OmitsAZeroScroll_AndKeepsAZeroMove()
    {
        var body = PcMessages.Pointer(0, 0, 0, 0).Body;

        body.GetProperty("dx").GetInt32().Should().Be(0);
        body.GetProperty("dy").GetInt32().Should().Be(0);
        body.TryGetProperty("scrollX", out _).Should().BeFalse();
        body.TryGetProperty("scrollY", out _).Should().BeFalse();
    }

    [Fact]
    public void Pointer_KeepsNegativeNumbers_AndEachScrollAxisIndependently()
    {
        var body = PcMessages.Pointer(-5, 7, 0, -3).Body;

        body.GetProperty("dx").GetInt32().Should().Be(-5);
        body.GetProperty("dy").GetInt32().Should().Be(7);
        body.TryGetProperty("scrollX", out _).Should().BeFalse();
        body.GetProperty("scrollY").GetInt32().Should().Be(-3);
    }

    [Theory]
    [InlineData(-12)]
    [InlineData(-1)]
    [InlineData(1)]
    [InlineData(12)]
    public void Zoom_SendsTheStepsAsGiven(int steps) =>
        PcMessages.Zoom(steps).Body.GetProperty("steps").GetInt32().Should().Be(steps);

    [Fact]
    public void Zoom_DoesNotValidateTheRange_SoTheRouteMustDoIt() =>
        PcMessages.Zoom(0).Body.GetProperty("steps").GetInt32().Should().Be(0);

    [Fact]
    public void Volume_WithNothing_SendsAnEmptyBody()
    {
        var body = PcMessages.Volume(null, null).Body;

        body.EnumerateObject().Should().BeEmpty();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(100)]
    public void Volume_KeepsTheBoundaryLevels_IncludingZero(int level)
    {
        var body = PcMessages.Volume(level, null).Body;

        body.GetProperty("level").GetInt32().Should().Be(level);
        body.TryGetProperty("muted", out _).Should().BeFalse();
    }

    [Fact]
    public void Volume_KeepsMutedFalse_BecauseUnmutingIsNotTheSameAsOmitting()
    {
        var body = PcMessages.Volume(null, false).Body;

        body.GetProperty("muted").GetBoolean().Should().BeFalse();
        body.TryGetProperty("level", out _).Should().BeFalse();
    }

    [Theory]
    [InlineData(1, false)]
    [InlineData(2, true)]
    [InlineData(0, true)]
    [InlineData(-1, true)]
    public void Media_OmitsOnlyASingleStep(int steps, bool present)
    {
        var body = PcMessages.Media(PcMediaV1BodyAction.VolumeUp, steps).Body;

        body.TryGetProperty("steps", out var value).Should().Be(present);
        if (present)
        {
            value.GetInt32().Should().Be(steps);
        }
    }

    // ---- clique ----

    [Fact]
    public void ClickFitsV1_WithNullEmptyAndZeroExtras_IsTrue()
    {
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null)).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, Modifiers: [])).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, GapMs: 0)).Should().BeTrue();
    }

    [Theory]
    [InlineData(1)]
    [InlineData(-1)]
    public void ClickFitsV1_AnyNonZeroGap_NeedsV2(int gap) =>
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, GapMs: gap)).Should().BeFalse();

    [Fact]
    public void ClickFor_WithADefaultRequest_IsAV1Click_WithClickAsTheDefaultAction()
    {
        var message = PcMessages.ClickFor(new PcClickRequest("LEFT", null));

        message.Type.Should().Be("pc.click.v1");
        message.Delivery.Should().Be(AgentDelivery.Immediate);
        message.Body.GetProperty("button").GetString().Should().Be("LEFT");
    }

    [Fact]
    public void ClickFor_WithAModifier_IsV2_AndDropsTheDefaultAction()
    {
        var message = PcMessages.ClickFor(new PcClickRequest("RIGHT", "CLICK", Modifiers: ["CTRL"]));

        message.Type.Should().Be("pc.click.v2");
        message.Body.GetProperty("button").GetString().Should().Be("RIGHT");
        message.Body.GetProperty("modifiers").GetArrayLength().Should().Be(1);
        message.Body.TryGetProperty("action", out _).Should().BeFalse();
        message.Body.TryGetProperty("gapMs", out _).Should().BeFalse();
    }

    [Fact]
    public void ClickFor_WithAGapAndADouble_IsV2_WithBothFields()
    {
        var message = PcMessages.ClickFor(new PcClickRequest("LEFT", "DOUBLE", GapMs: 150));

        message.Type.Should().Be("pc.click.v2");
        message.Body.GetProperty("action").GetString().Should().Be("DOUBLE");
        message.Body.GetProperty("gapMs").GetInt32().Should().Be(150);
        message.Body.TryGetProperty("modifiers", out _).Should().BeFalse();
    }

    [Fact]
    public void ClickFor_WithANegativeGap_IsV2_ButTheGapIsNotSent()
    {
        var message = PcMessages.ClickFor(new PcClickRequest("LEFT", null, GapMs: -5));

        message.Type.Should().Be("pc.click.v2");
        message.Body.TryGetProperty("gapMs", out _).Should().BeFalse();
    }

    [Fact]
    public void ClickFor_WithADownAction_InV2_IsSentAsAClickBecauseV2HasNoHold()
    {
        // Contrato do chamador: a rota recusa DOWN/UP com modificador antes de chegar aqui; sem ela o DOWN viraria o padrão.
        var message = PcMessages.ClickFor(new PcClickRequest("LEFT", "DOWN", Modifiers: ["SHIFT"]));

        message.Type.Should().Be("pc.click.v2");
        message.Body.TryGetProperty("action", out _).Should().BeFalse();
    }

    [Theory]
    [InlineData("left")]
    [InlineData("")]
    [InlineData("MIDDLE ")]
    public void ClickFor_WithAnUnknownButton_FailsWithKeyNotFound(string button) =>
        FluentActions.Invoking(() => PcMessages.ClickFor(new PcClickRequest(button, null))).Should().Throw<KeyNotFoundException>();

    [Fact]
    public void ClickFor_WithANullButton_Fails() =>
        FluentActions.Invoking(() => PcMessages.ClickFor(new PcClickRequest(null, null))).Should().Throw<ArgumentNullException>();

    [Fact]
    public void ClickFor_WithAnUnknownActionOrModifier_FailsWithKeyNotFound()
    {
        FluentActions.Invoking(() => PcMessages.ClickFor(new PcClickRequest("LEFT", "TRIPLE"))).Should().Throw<KeyNotFoundException>();
        FluentActions.Invoking(() => PcMessages.ClickFor(new PcClickRequest("LEFT", null, Modifiers: ["WIN"]))).Should().Throw<KeyNotFoundException>();
    }

    [Fact]
    public void ClickFor_WithRepeatedModifiers_KeepsThemAll()
    {
        var message = PcMessages.ClickFor(new PcClickRequest("LEFT", null, Modifiers: ["CTRL", "CTRL"]));

        message.Body.GetProperty("modifiers").GetArrayLength().Should().Be(2);
    }
}
