using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: argumentos nulos, operação e aparelho no envelope, e o que <c>WithSeq</c>, <c>WithTarget</c> e <c>WithCountdown</c> acrescentam.</summary>
public sealed class PcMessagesEdgeEnvelopeTests
{
    private static readonly JsonElement Body = JsonDocument.Parse("""{"key":"ENTER"}""").RootElement.Clone();
    private static readonly PcOrigin Origin = new("op-1", "device-1", "Phone");

    private static OutboundMessage Message() => new("pc.key.v1", Body, AgentDelivery.WaitForReconnect);

    // ---- os argumentos nulos ----

    [Fact]
    public void NullArguments_AreRefusedByEveryHelperThatTakesARequestOrMessage()
    {
        FluentActions.Invoking(() => PcMessages.WithSeq(null!, 1)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.WithTarget(null!, "vlc")).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.WithCountdown(null!, Guid.NewGuid())).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.WithOrigin(null!, [], Origin, true)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.WithOrigin(Message(), null!, Origin, true)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.ClickFitsV1(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.ClickFor(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.KeyFitsV1(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.KeyFor(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.TextFitsV1(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.TextHasLines(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.TextCapability(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.TextPresses(null!)).Should().Throw<ArgumentNullException>();
        FluentActions.Invoking(() => PcMessages.TextFor(null!)).Should().Throw<ArgumentNullException>();
    }

    // ---- o envelope: operação e aparelho ----

    [Fact]
    public void WithoutAnOrigin_TheMessageComesBackUntouched()
    {
        var message = Message();

        PcMessages.WithOrigin(message, [PcMessages.OperationCapability, PcMessages.DeviceCapability], null, true).Should().BeSameAs(message);
    }

    [Fact]
    public void WithOperationOff_EvenAnAgentThatDeclaresItGetsNoOperation()
    {
        var sent = PcMessages.WithOrigin(Message(), [PcMessages.OperationCapability, PcMessages.DeviceCapability], Origin, withOperation: false);

        sent.OperationId.Should().BeNull("o movimento do mouse nunca leva operação");
        sent.DeviceId.Should().Be("device-1");
        sent.DeviceName.Should().Be("Phone");
    }

    [Fact]
    public void AnOriginWithoutADeviceId_NeverSendsTheDeviceNameAlone()
    {
        var origin = new PcOrigin("op-1", null, "Phone");

        var sent = PcMessages.WithOrigin(Message(), [PcMessages.OperationCapability, PcMessages.DeviceCapability], origin, true);

        sent.DeviceId.Should().BeNull();
        sent.DeviceName.Should().BeNull();
        sent.OperationId.Should().Be("op-1");
    }

    [Fact]
    public void TheCapabilityMatchIsExactAndCaseSensitive()
    {
        var sent = PcMessages.WithOrigin(Message(), ["PC.OP.V1", "PC.DEVICE.V1", " pc.op.v1"], Origin, true);

        sent.OperationId.Should().BeNull();
        sent.DeviceId.Should().BeNull();
    }

    [Fact]
    public void WithOrigin_ReplacesAnEnvelopeThatWasAlreadyFilled()
    {
        var filled = Message() with { OperationId = "old", DeviceId = "old", DeviceName = "old" };

        var sent = PcMessages.WithOrigin(filled, ["pc.control.v1"], Origin, true);

        sent.OperationId.Should().BeNull();
        sent.DeviceId.Should().BeNull();
        sent.DeviceName.Should().BeNull();
    }

    // ---- WithSeq, WithTarget, WithCountdown ----

    [Fact]
    public void WithSeq_WithNothingToAdd_KeepsTheBodyAsItWas()
    {
        var sent = PcMessages.WithSeq(Message(), null);

        sent.Body.GetRawText().Should().Be("""{"key":"ENTER"}""");
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(int.MaxValue)]
    public void WithSeq_CarriesAnyNumberItIsGiven(int seq)
    {
        var body = PcMessages.WithSeq(Message(), seq).Body;

        body.GetProperty("seq").GetInt32().Should().Be(seq);
        body.GetProperty("key").GetString().Should().Be("ENTER");
    }

    [Fact]
    public void WithSeq_AddsTheEpochAndKeepsAnEmptyOne()
    {
        var body = PcMessages.WithSeq(Message(), 3, "").Body;

        body.GetProperty("epoch").GetString().Should().BeEmpty();
        body.GetProperty("seq").GetInt32().Should().Be(3);
    }

    [Fact]
    public void WithSeq_OverwritesASeqAlreadyInTheBody_AndLeavesTheOriginalMessageAlone()
    {
        var original = Message() with { Body = JsonDocument.Parse("""{"key":"A","seq":1}""").RootElement.Clone() };

        var sent = PcMessages.WithSeq(original, 9);

        sent.Body.GetProperty("seq").GetInt32().Should().Be(9);
        original.Body.GetProperty("seq").GetInt32().Should().Be(1);
        sent.Type.Should().Be(original.Type);
        sent.Delivery.Should().Be(original.Delivery);
    }

    [Fact]
    public void WithSeq_OnABodyThatIsNotAnObject_Fails()
    {
        var message = Message() with { Body = JsonDocument.Parse("[]").RootElement.Clone() };

        FluentActions.Invoking(() => PcMessages.WithSeq(message, 1)).Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void WithTarget_SetsTheTargetAndReplacesAPreviousOne()
    {
        var once = PcMessages.WithTarget(Message(), "browser");
        var twice = PcMessages.WithTarget(once, "vlc");

        once.Body.GetProperty("target").GetString().Should().Be("browser");
        twice.Body.GetProperty("target").GetString().Should().Be("vlc");
        twice.Body.GetProperty("key").GetString().Should().Be("ENTER");
    }

    [Fact]
    public void WithTarget_DoesNotCheckTheNameItIsGiven_SoTheCallerMustValidateAgainstTargets()
    {
        // Contrato do chamador: a montagem copia o texto; quem valida é quem consulta PcMessages.Targets.
        PcMessages.WithTarget(Message(), "notepad").Body.GetProperty("target").GetString().Should().Be("notepad");
        PcMessages.Targets.Contains("notepad").Should().BeFalse();
    }

    [Fact]
    public void WithCountdown_AddsTheIdInLowercaseHyphenatedForm()
    {
        var id = Guid.Parse("0192F1E4-7B3A-7C2E-9D11-5A4B6C7D8E11");

        var sent = PcMessages.WithCountdown(PcMessages.Power(PcPowerV1BodyAction.CancelShutdown), id);

        sent.Body.GetProperty("countdownId").GetString().Should().Be("0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e11");
        sent.Body.GetProperty("action").GetString().Should().Be("CANCEL_SHUTDOWN");
    }

    [Fact]
    public void WithCountdown_WithAnEmptyGuid_StillSendsTheField()
    {
        var sent = PcMessages.WithCountdown(PcMessages.Power(PcPowerV1BodyAction.CancelShutdown), Guid.Empty);

        sent.Body.GetProperty("countdownId").GetString().Should().Be("00000000-0000-0000-0000-000000000000");
    }

    [Fact]
    public void PowerOutcomeAck_CarriesTheOutcomeVerbatim_EvenWhenEmpty()
    {
        var sent = PcMessages.PowerOutcomeAck(Guid.Empty, "");

        sent.Type.Should().Be("pc.power.outcome.ack.v1");
        sent.Delivery.Should().Be(AgentDelivery.Immediate);
        sent.Body.GetProperty("outcome").GetString().Should().BeEmpty();
    }
}
