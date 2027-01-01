using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: entradas nulas, vazias e inválidas, a escolha entre as versões do contrato e o que cada montagem deixa de fora.</summary>
public sealed class PcMessagesEdgeTests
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

    // ---- energia ----

    [Theory]
    [InlineData(PcPowerV2BodyAction.Hibernate, "pc.power.hibernate.v1")]
    [InlineData(PcPowerV2BodyAction.Restart, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.Logoff, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.MonitorOff, "pc.power.v2")]
    [InlineData(PcPowerV2BodyAction.Lock, "pc.power.v2")]
    public void OnlyHibernateAsksForItsOwnCapability(PcPowerV2BodyAction action, string expected) =>
        PcMessages.PowerV2CapabilityFor(action).Should().Be(expected);

    [Fact]
    public void AnUndefinedPowerAction_FallsBackToTheV2Capability() =>
        PcMessages.PowerV2CapabilityFor((PcPowerV2BodyAction)999).Should().Be(PcMessages.PowerV2Capability);

    [Fact]
    public void EveryPowerV1Action_ExistsInTheV2Table_WithTheSameWireName()
    {
        foreach (var (name, _) in PcMessages.PowerActions)
        {
            PcMessages.PowerV2Actions.Should().ContainKey(name);
        }

        PcMessages.PowerV2Actions.Count.Should().Be(Enum.GetValues<PcPowerV2BodyAction>().Length);
    }

    [Fact]
    public void EveryActionThatNeedsConfirmation_IsAKnownPowerAction_AndTheImmediateOnesAreNot()
    {
        foreach (var name in PcMessages.ConfirmedPowerActions)
        {
            PcMessages.PowerV2Actions.Should().ContainKey(name);
        }

        PcMessages.ConfirmedPowerActions.Should().NotContain(["LOCK", "CANCEL_SHUTDOWN", "MONITOR_OFF"]);
    }

    [Fact]
    public void ThePowerTables_AreCaseSensitive()
    {
        PcMessages.PowerV2Actions.ContainsKey("shutdown").Should().BeFalse();
        PcMessages.PowerV2Actions.ContainsKey("").Should().BeFalse();
        PcMessages.ConfirmedPowerActions.Contains("shutdown").Should().BeFalse();
    }

    // ---- as tabelas de nomes ----

    [Fact]
    public void EveryTableHasOneEntryPerEnumValue_SoNoWireNameCollides()
    {
        PcMessages.Buttons.Count.Should().Be(Enum.GetValues<PcClickV1BodyButton>().Length);
        PcMessages.ClickActions.Count.Should().Be(Enum.GetValues<PcClickV1BodyAction>().Length);
        PcMessages.ClickModifiers.Count.Should().Be(Enum.GetValues<PcClickV2BodyModifiersItem>().Length);
        PcMessages.Keys.Count.Should().Be(Enum.GetValues<PcKeyV1BodyKey>().Length);
        PcMessages.KeysV2.Count.Should().Be(Enum.GetValues<PcKeyV2BodyKey>().Length);
        PcMessages.Modifiers.Count.Should().Be(Enum.GetValues<PcKeyV1BodyModifiersItem>().Length);
        PcMessages.ModifiersV2.Count.Should().Be(Enum.GetValues<PcKeyV2BodyModifiersItem>().Length);
        PcMessages.KeyActions.Count.Should().Be(Enum.GetValues<PcKeyV2BodyAction>().Length);
        PcMessages.TextKeys.Count.Should().Be(Enum.GetValues<PcTextV2BodyKey>().Length);
        PcMessages.MediaActions.Count.Should().Be(Enum.GetValues<PcMediaV1BodyAction>().Length);
        PcMessages.PowerActions.Count.Should().Be(Enum.GetValues<PcPowerV1BodyAction>().Length);
    }

    [Fact]
    public void EveryV1Key_IsAlsoAV2Key_ButNotTheOtherWayAround()
    {
        PcMessages.Keys.Keys.Except(PcMessages.KeysV2.Keys).Should().BeEmpty();
        PcMessages.KeysV2.Keys.Except(PcMessages.Keys.Keys).Should().Contain(["CTRL", "WIN"]);
    }

    [Fact]
    public void HoldableKeys_AreExactlyTheModifiers_AndAllAreV2Keys()
    {
        PcMessages.HoldableKeys.Should().BeEquivalentTo(["CTRL", "ALT", "SHIFT", "WIN"]);
        PcMessages.HoldableKeys.Should().OnlyContain(key => PcMessages.KeysV2.ContainsKey(key));
        PcMessages.HoldableKeys.Should().OnlyContain(key => !PcMessages.Keys.ContainsKey(key));
    }

    [Fact]
    public void Targets_AreTheThreeProgramsOfTheContract_InLowercase() =>
        PcMessages.Targets.Should().BeEquivalentTo(["browser", "spotify", "vlc"]);

    [Theory]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("Browser")]
    [InlineData("enter ")]
    public void TheNameTables_RefuseEmptyBlankAndWrongCaseNames(string name)
    {
        PcMessages.Buttons.ContainsKey(name).Should().BeFalse();
        PcMessages.Keys.ContainsKey(name).Should().BeFalse();
        PcMessages.KeysV2.ContainsKey(name).Should().BeFalse();
        PcMessages.Targets.Contains(name).Should().BeFalse();
    }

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

    // ---- texto ----

    [Fact]
    public void TextEditsAnything_NullEmptyAndZeroErase_AreFalse()
    {
        PcMessages.TextEditsAnything(null).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest(null)).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest("")).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest("", Erase: 0)).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest("", Erase: -4)).Should().BeFalse();
    }

    [Fact]
    public void TextEditsAnything_AWhitespaceOnlyText_Counts_AndSoDoesEraseOrAKey()
    {
        PcMessages.TextEditsAnything(new PcTextRequest(" ")).Should().BeTrue();
        PcMessages.TextEditsAnything(new PcTextRequest(null, Erase: 1)).Should().BeTrue();
        PcMessages.TextEditsAnything(new PcTextRequest(null, Key: "ENTER")).Should().BeTrue();
    }

    [Fact]
    public void TextFitsV1_OnlyForPlainNonEmptyText()
    {
        PcMessages.TextFitsV1(new PcTextRequest("olá")).Should().BeTrue();
        PcMessages.TextFitsV1(new PcTextRequest("")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest(null)).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("a", Erase: 1)).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("a", Key: "TAB")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("a\nb")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("a\tb")).Should().BeFalse();
    }

    [Fact]
    public void TextFitsV1_ACarriageReturnAlone_IsNotALineBreak()
    {
        PcMessages.TextHasLines(new PcTextRequest("a\rb")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("a\rb")).Should().BeTrue();
    }

    [Fact]
    public void TextHasLines_NullAndEmptyText_AreFalse()
    {
        PcMessages.TextHasLines(new PcTextRequest(null)).Should().BeFalse();
        PcMessages.TextHasLines(new PcTextRequest("")).Should().BeFalse();
    }

    [Fact]
    public void TextCapability_PicksNoneV2OrV3_InThatOrderOfNeed()
    {
        PcMessages.TextCapability(new PcTextRequest("plain")).Should().BeNull();
        PcMessages.TextCapability(new PcTextRequest("plain", Erase: 2)).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextCapability(new PcTextRequest(null, Key: "ENTER")).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextCapability(new PcTextRequest(null)).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextCapability(new PcTextRequest("a\nb")).Should().Be(PcMessages.TextV3Capability);
        PcMessages.TextCapability(new PcTextRequest("a\nb", Erase: 1, Key: "TAB")).Should().Be(PcMessages.TextV3Capability);
    }

    [Fact]
    public void TextPresses_CountsEraseKeyAndEachLineBreakOrTab()
    {
        PcMessages.TextPresses(new PcTextRequest(null)).Should().Be(0);
        PcMessages.TextPresses(new PcTextRequest("plain")).Should().Be(0);
        PcMessages.TextPresses(new PcTextRequest("a\n\n\tb", Erase: 3, Key: "ENTER")).Should().Be(3 + 1 + 3);
    }

    [Fact]
    public void TextPresses_ANegativeErase_SubtractsFromTheTotal()
    {
        // Entrada que a rota recusa antes: aqui só se registra que a conta não protege contra negativo.
        PcMessages.TextPresses(new PcTextRequest("a", Erase: -2)).Should().Be(-2);
    }

    [Fact]
    public void TextFor_APlainText_IsV1()
    {
        var message = PcMessages.TextFor(new PcTextRequest("oi"));

        message.Type.Should().Be("pc.text.v1");
        message.Body.GetProperty("text").GetString().Should().Be("oi");
    }

    [Fact]
    public void TextFor_EraseOnly_IsV2_WithoutTheEmptyText()
    {
        var message = PcMessages.TextFor(new PcTextRequest("", Erase: 4));

        message.Type.Should().Be("pc.text.v2");
        message.Body.GetProperty("erase").GetInt32().Should().Be(4);
        message.Body.TryGetProperty("text", out _).Should().BeFalse();
        message.Body.TryGetProperty("key", out _).Should().BeFalse();
    }

    [Fact]
    public void TextFor_KeyOnly_IsV2_WithoutEraseOrText()
    {
        var message = PcMessages.TextFor(new PcTextRequest(null, Erase: 0, Key: "TAB"));

        message.Type.Should().Be("pc.text.v2");
        message.Body.GetProperty("key").GetString().Should().Be("TAB");
        message.Body.TryGetProperty("erase", out _).Should().BeFalse();
    }

    [Fact]
    public void TextFor_WithLineBreaks_IsV3_KeepingTheTextWhole_AndTheEraseAndKey()
    {
        var message = PcMessages.TextFor(new PcTextRequest("a\nb\tc", Erase: 2, Key: "ENTER"));

        message.Type.Should().Be("pc.text.v3");
        message.Body.GetProperty("text").GetString().Should().Be("a\nb\tc");
        message.Body.GetProperty("erase").GetInt32().Should().Be(2);
        message.Body.GetProperty("key").GetString().Should().Be("ENTER");
    }

    [Fact]
    public void TextFor_WithLineBreaksAndNothingElse_IsV3_WithoutEraseOrKey()
    {
        var message = PcMessages.TextFor(new PcTextRequest("\n"));

        message.Type.Should().Be("pc.text.v3");
        message.Body.TryGetProperty("erase", out _).Should().BeFalse();
        message.Body.TryGetProperty("key", out _).Should().BeFalse();
    }

    [Fact]
    public void TextFor_WithAnUnknownKey_FailsInV2AndV3()
    {
        FluentActions.Invoking(() => PcMessages.TextFor(new PcTextRequest(null, Key: "ESC"))).Should().Throw<KeyNotFoundException>();
        FluentActions.Invoking(() => PcMessages.TextFor(new PcTextRequest("a\nb", Key: "ESC"))).Should().Throw<KeyNotFoundException>();
    }

    [Fact]
    public void Text_KeepsUnicodeAndAstralCharacters()
    {
        const string text = "ação 😀 \u0000";

        PcMessages.Text(text).Body.GetProperty("text").GetString().Should().Be(text);
    }

    // ---- área de transferência e aplicativos ----

    [Fact]
    public void ClipboardQueryAndMediaQuery_HaveAnEmptyBody()
    {
        PcMessages.ClipboardQuery().Body.EnumerateObject().Should().BeEmpty();
        PcMessages.MediaQuery().Body.EnumerateObject().Should().BeEmpty();
    }

    [Fact]
    public void ClipboardSet_WithAnEmptyText_IsRefusedByTheContractConverter_SoTheRouteMustRefuseItFirst() =>
        FluentActions.Invoking(() => PcMessages.ClipboardSet("")).Should().Throw<Exception>();

    // ---- canal direto ----

    [Fact]
    public void RtcOffer_WithoutScopes_OmitsTheFieldsOfNewerAgents()
    {
        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600).Body;

        body.TryGetProperty("scopes", out _).Should().BeFalse();
        body.TryGetProperty("ticket", out _).Should().BeFalse();
        body.TryGetProperty("parentSessionId", out _).Should().BeFalse();
        body.GetProperty("tokenTtlSeconds").GetInt32().Should().Be(30);
        body.GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(600);
    }

    [Fact]
    public void RtcOffer_AnUnknownScopeName_FallsBackToPc()
    {
        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600, scopes: ["admin", "tv", "screen"]).Body;

        body.GetProperty("scopes").EnumerateArray().Select(e => e.GetString()).Should().Equal("pc", "tv", "screen");
    }

    [Fact]
    public void RtcOffer_AnEmptyScopeList_SendsAnEmptyArray_NotNull()
    {
        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600, scopes: []).Body;

        body.GetProperty("scopes").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public void RtcOffer_TicketAndParent_AreSentOnlyWhenGiven()
    {
        var parent = Guid.NewGuid();

        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600, ticket: "t-1", parentSessionId: parent).Body;

        body.GetProperty("ticket").GetString().Should().Be("t-1");
        body.GetProperty("parentSessionId").GetGuid().Should().Be(parent);
    }

    [Fact]
    public void RtcCandidate_AnEmptyCandidate_IsRefusedByTheContractConverter() =>
        FluentActions.Invoking(() => PcMessages.RtcCandidate(Guid.NewGuid(), "", null, null)).Should().Throw<Exception>();

    [Fact]
    public void RtcCandidate_WithNullMidAndIndex_OmitsBothFields()
    {
        var body = PcMessages.RtcCandidate(Guid.NewGuid(), "candidate:1", null, null).Body;

        body.TryGetProperty("sdpMid", out _).Should().BeFalse();
        body.TryGetProperty("sdpMLineIndex", out _).Should().BeFalse();
    }

    [Fact]
    public void RtcCandidate_KeepsAZeroLineIndex()
    {
        var body = PcMessages.RtcCandidate(Guid.NewGuid(), "candidate:1", "0", 0).Body;

        body.GetProperty("sdpMLineIndex").GetInt64().Should().Be(0);
        body.GetProperty("sdpMid").GetString().Should().Be("0");
    }

    [Fact]
    public void RtcReconciled_ListsExactlyTheOneSession()
    {
        var id = Guid.NewGuid();

        var body = PcMessages.RtcReconciled(id).Body;

        body.GetProperty("sessionIds").EnumerateArray().Select(e => e.GetGuid()).Should().Equal(id);
    }

    // ---- entrega ----

    [Fact]
    public void EveryCommandIsLive_SoItFailsAtOnceWithoutASession()
    {
        var all = new[]
        {
            PcMessages.Pointer(1, 1, 0, 0),
            PcMessages.Click(PcClickV1BodyButton.Left, PcClickV1BodyAction.Click),
            PcMessages.Key(PcKeyV1BodyKey.A, []),
            PcMessages.Text("a"),
            PcMessages.Media(PcMediaV1BodyAction.Next, 1),
            PcMessages.Zoom(1),
            PcMessages.Volume(10, null),
            PcMessages.Power(PcPowerV1BodyAction.Lock),
            PcMessages.PowerV2(PcPowerV2BodyAction.Hibernate),
            PcMessages.AppLaunch("app"),
            PcMessages.MediaQuery(),
            PcMessages.ClipboardQuery(),
            PcMessages.ClipboardSet("x"),
            PcMessages.RtcClose(Guid.NewGuid(), PcRtcCloseV1BodyReason.Requested),
            PcMessages.RtcReconciled(Guid.NewGuid()),
            PcMessages.PowerOutcomeAck(Guid.NewGuid(), "done"),
        };

        all.Should().OnlyContain(message => message.Delivery == AgentDelivery.Immediate);
        all.Select(message => message.Type).Should().OnlyHaveUniqueItems();
    }
}
