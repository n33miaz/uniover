using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do contrato <c>pc.*</c> (<see cref="PcValidator"/>) e as decisões de versão de <see cref="PcMessages"/>: bordas, nulos, vazios e combinações.</summary>
public sealed class PcControlEdgeTests
{
    private const string Epoch = "0123456789abcdef";

    // ---- o número e a época ----

    [Theory]
    [InlineData("0123456789abcdef", true)]
    [InlineData("ffffffffffffffff", true)]
    [InlineData("0000000000000000", true)]
    [InlineData("0123456789ABCDEF", false)]
    [InlineData("0123456789abcde", false)]
    [InlineData("0123456789abcdef0", false)]
    [InlineData("0123456789abcdeg", false)]
    [InlineData("", false)]
    [InlineData("0123456789abcde ", false)]
    [InlineData("٠١٢٣٤٥٦٧٨٩abcdef", false)]
    public void TheEpochIsSixteenLowercaseHexCharacters(string epoch, bool valid)
    {
        PcValidator.IsEpoch(epoch).Should().Be(valid);
        PcValidator.Media(new PcMediaRequest("NEXT", null, Epoch: epoch)).ContainsKey("epoch").Should().Be(!valid);
    }

    [Fact]
    public void AMissingEpochIsNotAnError() =>
        PcValidator.Media(new PcMediaRequest("NEXT", null, 0, null)).Should().BeEmpty();

    [Fact]
    public void ABadSeqAndABadEpochAreBothReported()
    {
        var errors = PcValidator.Zoom(new PcZoomRequest(1, -1, "XYZ"));

        errors.Should().ContainKey("seq").And.ContainKey("epoch");
        errors.Should().NotContainKey("steps");
    }

    [Fact]
    public void TheSeqAcceptsZeroAndTheLargestInteger()
    {
        PcValidator.Volume(new PcVolumeRequest(10, null, 0, Epoch)).Should().BeEmpty();
        PcValidator.Volume(new PcVolumeRequest(10, null, int.MaxValue, Epoch)).Should().BeEmpty();
        PcValidator.Volume(new PcVolumeRequest(10, null, int.MinValue, Epoch)).Should().ContainKey("seq");
    }

    // ---- o ponteiro ----

    [Theory]
    [InlineData(-2000, true)]
    [InlineData(2000, true)]
    [InlineData(-2001, false)]
    [InlineData(2001, false)]
    [InlineData(int.MinValue, false)]
    [InlineData(int.MaxValue, false)]
    [InlineData(0, true)]
    public void ThePointerLimitsAreInclusiveOnBothSides(int value, bool valid)
    {
        PcValidator.Pointer(new PcPointerRequest(value, 0, null, null)).ContainsKey("dx").Should().Be(!valid);
        PcValidator.Pointer(new PcPointerRequest(0, value, null, null)).ContainsKey("dy").Should().Be(!valid);
    }

    [Theory]
    [InlineData(-1200, true)]
    [InlineData(1200, true)]
    [InlineData(-1201, false)]
    [InlineData(1201, false)]
    [InlineData(int.MinValue, false)]
    public void TheScrollLimitsAreInclusiveAndTheSideIsOptional(int value, bool valid)
    {
        PcValidator.Pointer(new PcPointerRequest(0, 0, value, null)).ContainsKey("scrollX").Should().Be(!valid);
        PcValidator.Pointer(new PcPointerRequest(0, 0, null, value)).ContainsKey("scrollY").Should().Be(!valid);
    }

    [Fact]
    public void EachPointerErrorIsMappedToItsOwnField()
    {
        var errors = PcValidator.Pointer(new PcPointerRequest(3000, null, -5000, 5000, -1));

        errors.Keys.Should().BeEquivalentTo("dx", "dy", "scrollX", "scrollY", "seq");
        errors["dy"].Should().ContainSingle();
    }

    // ---- o clique ----

    [Theory]
    [InlineData("LEFT")]
    [InlineData("RIGHT")]
    [InlineData("MIDDLE")]
    public void EveryButtonOfTheContractIsAccepted(string button) =>
        PcValidator.Click(new PcClickRequest(button, null)).Should().BeEmpty();

    [Theory]
    [InlineData("")]
    [InlineData(" LEFT")]
    [InlineData("LEFT ")]
    [InlineData("Left")]
    [InlineData("BACK")]
    [InlineData(null)]
    public void AnythingElseIsNotAButton(string? button) =>
        PcValidator.Click(new PcClickRequest(button, null)).Should().ContainKey("button");

    [Theory]
    [InlineData("")]
    [InlineData("click")]
    [InlineData(" DOUBLE")]
    [InlineData("TRIPLE")]
    public void AnUnknownClickActionIsRefusedButAMissingOneIsTheDefault(string action)
    {
        PcValidator.Click(new PcClickRequest("LEFT", action)).Should().ContainKey("action");
        PcValidator.Click(new PcClickRequest("LEFT", null)).Should().BeEmpty();
    }

    [Fact]
    public void TheClickAcceptsAllThreeModifiersAndNoMoreThanThree()
    {
        PcValidator.Click(new PcClickRequest("LEFT", "CLICK", Modifiers: ["CTRL", "ALT", "SHIFT"])).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", "CLICK", Modifiers: ["CTRL", "ALT", "SHIFT", "CTRL"])).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", "CLICK", Modifiers: ["WIN"])).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", "CLICK", Modifiers: [])).Should().BeEmpty();
    }

    [Fact]
    public void AClickModifierCannotRepeatOrBeNullOrWrongCase()
    {
        PcValidator.Click(new PcClickRequest("LEFT", null, Modifiers: ["CTRL", "CTRL"])).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, Modifiers: [null!])).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, Modifiers: ["ctrl"])).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, Modifiers: [""])).Should().ContainKey("modifiers");
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, true)]
    [InlineData(1, true)]
    [InlineData(400, true)]
    [InlineData(401, false)]
    [InlineData(int.MinValue, false)]
    [InlineData(int.MaxValue, false)]
    public void TheGapIsFromZeroTo400Milliseconds(int gap, bool valid) =>
        PcValidator.Click(new PcClickRequest("LEFT", "DOUBLE", GapMs: gap)).ContainsKey("gapMs").Should().Be(!valid);

    [Theory]
    [InlineData("DOWN")]
    [InlineData("UP")]
    public void HoldingTheButtonNeverCarriesAModifierOrAGap(string action)
    {
        PcValidator.Click(new PcClickRequest("LEFT", action, Modifiers: ["CTRL"])).Should().ContainKey("action");
        PcValidator.Click(new PcClickRequest("LEFT", action, GapMs: 1)).Should().ContainKey("action");
        PcValidator.Click(new PcClickRequest("LEFT", action, GapMs: 400)).Should().ContainKey("action");
        PcValidator.Click(new PcClickRequest("LEFT", action, Modifiers: [], GapMs: 0)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", action)).Should().BeEmpty();
    }

    [Fact]
    public void AModifierOnAnUnknownActionKeepsTheOriginalActionMessage()
    {
        var errors = PcValidator.Click(new PcClickRequest("LEFT", "TRIPLE", Modifiers: ["CTRL"]));

        errors["action"].Should().ContainSingle().Which.Should().Contain("CLICK, DOUBLE, DOWN ou UP");
    }

    [Fact]
    public void AClickWithoutAnythingReportsOnlyTheButton() =>
        PcValidator.Click(new PcClickRequest(null, null)).Keys.Should().BeEquivalentTo("button");

    [Fact]
    public void AGapOutOfRangeOnAHeldButtonReportsTheGapAndNotTheAction()
    {
        var errors = PcValidator.Click(new PcClickRequest("LEFT", "DOWN", GapMs: -1));

        errors.Keys.Should().BeEquivalentTo("gapMs");
    }

    [Fact]
    public void OnlyAClickWithModifiersOrAGapNeedsTheV2()
    {
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null)).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, GapMs: 0)).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, Modifiers: [])).Should().BeTrue();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, GapMs: 1)).Should().BeFalse();
        PcMessages.ClickFitsV1(new PcClickRequest("LEFT", null, Modifiers: ["ALT"])).Should().BeFalse();
        Action nullRequest = () => PcMessages.ClickFitsV1(null!);
        nullRequest.Should().Throw<ArgumentNullException>();
    }

    // ---- a tecla ----

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(50, true)]
    [InlineData(51, false)]
    [InlineData(-1, false)]
    [InlineData(int.MinValue, false)]
    [InlineData(int.MaxValue, false)]
    public void TheKeyRepeatIsFromOneToFifty(int repeat, bool valid) =>
        PcValidator.Key(new PcKeyRequest("ENTER", null, repeat)).ContainsKey("repeat").Should().Be(!valid);

    [Fact]
    public void AMissingRepeatIsOne() =>
        PcValidator.Key(new PcKeyRequest("ENTER", null)).Should().BeEmpty();

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("enter")]
    [InlineData("ENTER ")]
    [InlineData("NOPE")]
    public void AKeyOutsideTheListIsRefused(string? key) =>
        PcValidator.Key(new PcKeyRequest(key, null)).Should().ContainKey("key");

    [Fact]
    public void TheKeyAcceptsAllFourModifiersOnce()
    {
        PcValidator.Key(new PcKeyRequest("A", ["CTRL", "ALT", "SHIFT", "WIN"])).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("A", ["CTRL", "ALT", "SHIFT", "WIN", "CTRL"])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("A", ["ALT", "ALT"])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("A", [null!])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("A", ["Ctrl"])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("A", [])).Should().BeEmpty();
    }

    [Theory]
    [InlineData("press")]
    [InlineData("")]
    [InlineData("HOLD")]
    public void AnUnknownKeyActionIsRefused(string action) =>
        PcValidator.Key(new PcKeyRequest("CTRL", null, Action: action)).Should().ContainKey("action");

    [Theory]
    [InlineData("DOWN")]
    [InlineData("UP")]
    public void HoldingAndReleasingOnlyWorkForTheModifiers(string action)
    {
        foreach (var key in new[] { "CTRL", "ALT", "SHIFT", "WIN" })
        {
            PcValidator.Key(new PcKeyRequest(key, null, Action: action)).Should().BeEmpty();
        }

        PcValidator.Key(new PcKeyRequest("A", null, Action: action)).Should().ContainKey("action");
        PcValidator.Key(new PcKeyRequest("ENTER", null, Action: action)).Should().ContainKey("action");
    }

    [Fact]
    public void HoldingAKeyWithoutNamingItOnlyReportsTheKey()
    {
        var errors = PcValidator.Key(new PcKeyRequest(null, null, Action: "DOWN"));

        errors.Keys.Should().BeEquivalentTo("key");
    }

    [Fact]
    public void HoldingAKeyDoesNotTakeModifiersOrARepeatBeyondOne()
    {
        PcValidator.Key(new PcKeyRequest("CTRL", ["ALT"], Action: "DOWN")).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("CTRL", [], Action: "DOWN")).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("CTRL", null, 1, "UP")).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("CTRL", null, 2, "UP")).Should().ContainKey("repeat");
        PcValidator.Key(new PcKeyRequest("CTRL", null, 50, "DOWN")).Should().ContainKey("repeat");
    }

    [Fact]
    public void HoldingKeepsTheRangeMessageOfAnOutOfRangeRepeat()
    {
        var errors = PcValidator.Key(new PcKeyRequest("CTRL", null, 0, "DOWN"));

        errors["repeat"].Should().ContainSingle().Which.Should().Contain("1 a 50");
    }

    [Fact]
    public void PressingWithModifiersAndARepeatIsFine() =>
        PcValidator.Key(new PcKeyRequest("A", ["CTRL"], 5, "PRESS")).Should().BeEmpty();

    [Fact]
    public void ANullKeyRequestOnlyFailsOnTheKey() =>
        PcValidator.Key(null).Keys.Should().BeEquivalentTo("key");

    [Fact]
    public void TheKeyFitsV1OnlyWhenPressedOnceWithAV1Key()
    {
        PcMessages.KeyFitsV1(new PcKeyRequest("A", null)).Should().BeTrue();
        PcMessages.KeyFitsV1(new PcKeyRequest("A", null, 1, "PRESS")).Should().BeTrue();
        PcMessages.KeyFitsV1(new PcKeyRequest("A", null, 2)).Should().BeFalse();
        PcMessages.KeyFitsV1(new PcKeyRequest("CTRL", null, Action: "DOWN")).Should().BeFalse();
        PcMessages.KeyFitsV1(new PcKeyRequest("CTRL", null, Action: "UP")).Should().BeFalse();
        Action nullRequest = () => PcMessages.KeyFitsV1(null!);
        nullRequest.Should().Throw<ArgumentNullException>();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("CTRL ")]
    [InlineData("A")]
    [InlineData("ctrl")]
    public void OnlyAModifierCanBeReleased(string? key) =>
        PcValidator.KeyRelease(new PcKeyReleaseRequest(key)).Should().ContainKey("key");

    [Fact]
    public void EveryModifierCanBeReleasedWithItsNumbering()
    {
        foreach (var key in new[] { "CTRL", "ALT", "SHIFT", "WIN" })
        {
            PcValidator.KeyRelease(new PcKeyReleaseRequest(key, 7, Epoch)).Should().BeEmpty();
        }

        PcValidator.KeyRelease(new PcKeyReleaseRequest("CTRL", -1, "bad")).Keys.Should().BeEquivalentTo("seq", "epoch");
        PcValidator.KeyRelease(null).Keys.Should().BeEquivalentTo("key");
    }

    // ---- o texto ----

    [Fact]
    public void TheTextLimitIsCountedInCharactersAndNotInBytesOrUtf16Units()
    {
        PcValidator.Text(new PcTextRequest(new string('a', 200))).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest(new string('a', 201))).Should().ContainKey("text");
        PcValidator.Text(new PcTextRequest(string.Concat(Enumerable.Repeat("😀", 200)))).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest(string.Concat(Enumerable.Repeat("😀", 201)))).Should().ContainKey("text");
        PcValidator.Text(new PcTextRequest(string.Concat(Enumerable.Repeat("é", 200)))).Should().BeEmpty();
    }

    [Fact]
    public void ALoneSurrogateStillCountsAsOneCharacter() =>
        PcValidator.Text(new PcTextRequest(new string('\ud83d', 200))).Should().BeEmpty();

    [Theory]
    [InlineData("a\nb")]
    [InlineData("a\tb")]
    [InlineData("\n")]
    [InlineData("\t")]
    [InlineData(" ")]
    [InlineData("  ")]
    public void NewLinesTabsAndBlanksAreValidText(string text) =>
        PcValidator.Text(new PcTextRequest(text)).Should().BeEmpty();

    [Theory]
    [InlineData("a\rb")]
    [InlineData("a\0b")]
    [InlineData("a\u001bb")]
    [InlineData("a\u007fb")]
    [InlineData("a\u0080b")]
    [InlineData("a\u009fb")]
    [InlineData("\u0008")]
    [InlineData("\u001f")]
    public void ControlCharactersBeyondNewLineAndTabAreRefused(string text) =>
        PcValidator.Text(new PcTextRequest(text)).Should().ContainKey("text");

    [Theory]
    [InlineData("a\u00a0b")]
    [InlineData("a\u00a0")]
    [InlineData("a\u2028b")]
    [InlineData("a\u200bb")]
    public void NonBreakingAndInvisibleFormattingCharactersAreNotControlCharacters(string text) =>
        PcValidator.Text(new PcTextRequest(text)).Should().BeEmpty();

    [Fact]
    public void TheLengthIsCheckedBeforeTheControlCharacters()
    {
        var errors = PcValidator.Text(new PcTextRequest(new string('a', 200) + "\r"));

        errors["text"].Should().ContainSingle().Which.Should().Contain("200");
    }

    [Theory]
    [InlineData(null, false)]
    [InlineData("", false)]
    public void AnEmptyTextAloneIsRefused(string? text, bool valid) =>
        PcValidator.Text(new PcTextRequest(text)).ContainsKey("text").Should().Be(!valid);

    [Fact]
    public void AnEmptyTextWithZeroToEraseStillHasNothingToDo()
    {
        PcValidator.Text(new PcTextRequest(null, Erase: 0)).Should().ContainKey("text");
        PcValidator.Text(new PcTextRequest("", Erase: 0)).Should().ContainKey("text");
        PcValidator.Text(null).Should().ContainKey("text");
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, true)]
    [InlineData(1, true)]
    [InlineData(200, true)]
    [InlineData(201, false)]
    [InlineData(int.MinValue, false)]
    [InlineData(int.MaxValue, false)]
    public void TheEraseCountIsFromZeroToTwoHundred(int erase, bool valid) =>
        PcValidator.Text(new PcTextRequest("x", Erase: erase)).ContainsKey("erase").Should().Be(!valid);

    [Fact]
    public void ErasingAloneOrAKeyAloneNeedsNoText()
    {
        PcValidator.Text(new PcTextRequest(null, Erase: 1)).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest("", Erase: 200)).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest(null, Key: "ENTER")).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest("", Key: "TAB")).Should().BeEmpty();
    }

    [Fact]
    public void ABadEraseOrKeyOnAnEmptyTextDoesNotAlsoReportTheText()
    {
        PcValidator.Text(new PcTextRequest(null, Erase: -1)).Keys.Should().BeEquivalentTo("erase");
        PcValidator.Text(new PcTextRequest(null, Erase: 201)).Keys.Should().BeEquivalentTo("erase");
        PcValidator.Text(new PcTextRequest(null, Key: "ESC")).Keys.Should().BeEquivalentTo("key");
        PcValidator.Text(new PcTextRequest("", Erase: -1, Key: "ESC")).Keys.Should().BeEquivalentTo("erase", "key");
    }

    [Theory]
    [InlineData("enter")]
    [InlineData("ESC")]
    [InlineData("")]
    [InlineData(" TAB")]
    public void OnlyEnterAndTabCanEndTheText(string key) =>
        PcValidator.Text(new PcTextRequest("x", Key: key)).Should().ContainKey("key");

    [Fact]
    public void ABadTextAndABadKeyAreBothReported() =>
        PcValidator.Text(new PcTextRequest(new string('a', 201), Key: "ESC", Erase: 5000)).Keys.Should().BeEquivalentTo("text", "key", "erase");

    [Fact]
    public void TheTextCapabilityFollowsTheShapeOfTheRequest()
    {
        PcMessages.TextCapability(new PcTextRequest("abc")).Should().BeNull();
        PcMessages.TextCapability(new PcTextRequest("abc", Erase: 0)).Should().BeNull();
        PcMessages.TextCapability(new PcTextRequest("abc", Erase: 1)).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextCapability(new PcTextRequest("abc", Key: "ENTER")).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextCapability(new PcTextRequest(null, Erase: 3)).Should().Be(PcMessages.TextV2Capability);
        PcMessages.TextCapability(new PcTextRequest("a\nb")).Should().Be(PcMessages.TextV3Capability);
        PcMessages.TextCapability(new PcTextRequest("a\tb", Erase: 2, Key: "TAB")).Should().Be(PcMessages.TextV3Capability);
    }

    [Fact]
    public void TheTextCostCountsEachEraseTheEndKeyAndEachLineOrTab()
    {
        PcMessages.TextPresses(new PcTextRequest("abc")).Should().Be(0);
        PcMessages.TextPresses(new PcTextRequest(null)).Should().Be(0);
        PcMessages.TextPresses(new PcTextRequest("abc", Erase: 4)).Should().Be(4);
        PcMessages.TextPresses(new PcTextRequest("abc", Key: "ENTER")).Should().Be(1);
        PcMessages.TextPresses(new PcTextRequest("a\nb\tc\n", Erase: 2, Key: "TAB")).Should().Be(2 + 1 + 3);
        PcMessages.TextPresses(new PcTextRequest(new string('\n', 200), Erase: 200, Key: "ENTER")).Should().Be(401);
    }

    [Fact]
    public void TheTextEditsNothingOnlyWhenThereIsNoTextNoEraseAndNoKey()
    {
        PcMessages.TextEditsAnything(null).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest(null)).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest("", Erase: 0)).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest("", Erase: -1)).Should().BeFalse();
        PcMessages.TextEditsAnything(new PcTextRequest("", Erase: 1)).Should().BeTrue();
        PcMessages.TextEditsAnything(new PcTextRequest(null, Key: "ENTER")).Should().BeTrue();
        PcMessages.TextEditsAnything(new PcTextRequest(" ")).Should().BeTrue();
    }

    [Fact]
    public void TheTextFitsV1OnlyAsPlainNonEmptyText()
    {
        PcMessages.TextFitsV1(new PcTextRequest("abc")).Should().BeTrue();
        PcMessages.TextFitsV1(new PcTextRequest("")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest(null)).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("a\nb")).Should().BeFalse();
        PcMessages.TextFitsV1(new PcTextRequest("abc", Erase: 1)).Should().BeFalse();
        PcMessages.TextHasLines(new PcTextRequest(null)).Should().BeFalse();
        PcMessages.TextHasLines(new PcTextRequest("\r")).Should().BeFalse();
        Action nullRequest = () => PcMessages.TextFitsV1(null!);
        nullRequest.Should().Throw<ArgumentNullException>();
    }

    [Theory]
    [InlineData("browser", true)]
    [InlineData("spotify", true)]
    [InlineData("vlc", true)]
    [InlineData("", false)]
    [InlineData("Browser", false)]
    [InlineData("vlc ", false)]
    [InlineData("chrome", false)]
    public void TheTargetIsOneOfTheKnownPrograms(string target, bool valid) =>
        PcValidator.Key(new PcKeyRequest("A", null, Target: target)).ContainsKey("target").Should().Be(!valid);

    // ---- a mídia ----

    [Fact]
    public void EveryMediaActionOfTheContractIsAcceptedAndNothingElse()
    {
        foreach (var action in PcMessages.MediaActions.Keys)
        {
            PcValidator.Media(new PcMediaRequest(action, null)).Should().BeEmpty(action);
        }

        PcValidator.Media(new PcMediaRequest(null, null)).Should().ContainKey("action");
        PcValidator.Media(new PcMediaRequest("", null)).Should().ContainKey("action");
        PcValidator.Media(new PcMediaRequest("play_pause", null)).Should().ContainKey("action");
        PcValidator.Media(null).Should().ContainKey("action");
    }

    [Theory]
    [InlineData(int.MinValue, false)]
    [InlineData(-1, false)]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(10, true)]
    [InlineData(11, false)]
    [InlineData(int.MaxValue, false)]
    public void TheMediaStepsAreFromOneToTen(int steps, bool valid) =>
        PcValidator.Media(new PcMediaRequest("NEXT", steps)).ContainsKey("steps").Should().Be(!valid);

    // ---- o zoom ----

    [Theory]
    [InlineData(-13, false)]
    [InlineData(-12, true)]
    [InlineData(-1, true)]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(12, true)]
    [InlineData(13, false)]
    [InlineData(int.MaxValue, false)]
    public void TheZoomIsFromMinusTwelveToTwelveWithoutZero(int steps, bool valid) =>
        PcValidator.Zoom(new PcZoomRequest(steps)).ContainsKey("steps").Should().Be(!valid);

    [Fact]
    public void AZoomWithoutStepsOrWithoutARequestIsRefused()
    {
        PcValidator.Zoom(new PcZoomRequest(null)).Should().ContainKey("steps");
        PcValidator.Zoom(null).Should().ContainKey("steps");
    }

    // ---- o volume ----

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, true)]
    [InlineData(100, true)]
    [InlineData(101, false)]
    [InlineData(int.MinValue, false)]
    [InlineData(int.MaxValue, false)]
    public void TheVolumeLevelIsFromZeroToOneHundred(int level, bool valid) =>
        PcValidator.Volume(new PcVolumeRequest(level, null)).ContainsKey("level").Should().Be(!valid);

    [Fact]
    public void TheVolumeNeedsALevelOrTheMuteAndAcceptsBoth()
    {
        PcValidator.Volume(new PcVolumeRequest(null, null)).Should().ContainKey("level");
        PcValidator.Volume(null).Should().ContainKey("level");
        PcValidator.Volume(new PcVolumeRequest(null, true)).Should().BeEmpty();
        PcValidator.Volume(new PcVolumeRequest(null, false)).Should().BeEmpty();
        PcValidator.Volume(new PcVolumeRequest(0, null)).Should().BeEmpty();
        PcValidator.Volume(new PcVolumeRequest(50, true)).Should().BeEmpty();
    }

    [Fact]
    public void AnOutOfRangeLevelIsStillRefusedWhenTheMuteIsPresent() =>
        PcValidator.Volume(new PcVolumeRequest(101, true)).Should().ContainKey("level");

    // ---- a área de transferência ----

    [Fact]
    public void TheClipboardTextIsFromOneToFiveThousandCharacters()
    {
        PcValidator.Clipboard(null).Should().ContainKey("text");
        PcValidator.Clipboard(new PcClipboardWriteRequest(null)).Should().ContainKey("text");
        PcValidator.Clipboard(new PcClipboardWriteRequest("")).Should().ContainKey("text");
        PcValidator.Clipboard(new PcClipboardWriteRequest("a")).Should().BeEmpty();
        PcValidator.Clipboard(new PcClipboardWriteRequest(new string('a', 5000))).Should().BeEmpty();
        PcValidator.Clipboard(new PcClipboardWriteRequest(new string('a', 5001))).Should().ContainKey("text");
    }

    [Theory]
    [InlineData("a\tb\nc\rd")]
    [InlineData("\r\n")]
    [InlineData("   ")]
    [InlineData("a\u00a0b")]
    public void TheClipboardKeepsTabsLinesAndBlanks(string text) =>
        PcValidator.Clipboard(new PcClipboardWriteRequest(text)).Should().BeEmpty();

    [Theory]
    [InlineData("a\0b")]
    [InlineData("a\u001bb")]
    [InlineData("a\u007fb")]
    [InlineData("a\u0085b")]
    [InlineData("a\u009fb")]
    public void TheClipboardRefusesTheOtherControlCharacters(string text) =>
        PcValidator.Clipboard(new PcClipboardWriteRequest(text)).Should().ContainKey("text");

    // ---- a energia ----

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("lock")]
    [InlineData("LOCK ")]
    [InlineData("REBOOT")]
    public void AnUnknownPowerActionIsRefused(string? action) =>
        PcValidator.Power(new PcPowerRequest(action, true)).Should().ContainKey("action");

    [Fact]
    public void ANullPowerRequestOnlyFailsOnTheAction() =>
        PcValidator.Power(null).Keys.Should().BeEquivalentTo("action");

    [Theory]
    [InlineData("SLEEP")]
    [InlineData("HIBERNATE")]
    [InlineData("SHUTDOWN")]
    [InlineData("RESTART")]
    [InlineData("LOGOFF")]
    public void TheActionsThatLoseWorkNeedAnExplicitConfirmation(string action)
    {
        PcValidator.Power(new PcPowerRequest(action, null)).Keys.Should().BeEquivalentTo("confirm");
        PcValidator.Power(new PcPowerRequest(action, false)).Keys.Should().BeEquivalentTo("confirm");
        PcValidator.Power(new PcPowerRequest(action, true)).Should().BeEmpty();
    }

    [Theory]
    [InlineData("LOCK")]
    [InlineData("MONITOR_OFF")]
    [InlineData("CANCEL_SHUTDOWN")]
    public void TheImmediateActionsNeedNoConfirmation(string action)
    {
        PcValidator.Power(new PcPowerRequest(action, null)).Should().BeEmpty();
        PcValidator.Power(new PcPowerRequest(action, false)).Should().BeEmpty();
        PcValidator.Power(new PcPowerRequest(action, true)).Should().BeEmpty();
    }

    [Fact]
    public void EveryPowerActionOfTheContractIsEitherConfirmedOrImmediate()
    {
        foreach (var action in PcMessages.PowerV2Actions.Keys)
        {
            var errors = PcValidator.Power(new PcPowerRequest(action, true));

            errors.Should().BeEmpty(action);
        }
    }

    [Theory]
    [InlineData("SHUTDOWN", 59, false)]
    [InlineData("SHUTDOWN", 60, true)]
    [InlineData("SHUTDOWN", 86400, true)]
    [InlineData("SHUTDOWN", 86401, false)]
    [InlineData("RESTART", 3600, false)]
    [InlineData("CANCEL_SHUTDOWN", 3600, false)]
    public void Power_OnlyAShutdownIsScheduled_FromAMinuteToADay(string action, int delay, bool valid)
    {
        var errors = PcValidator.Power(new PcPowerRequest(action, true, DelaySeconds: delay));
        errors.ContainsKey("delaySeconds").Should().Be(!valid);
        errors.Count.Should().Be(valid ? 0 : 1);
    }

    [Fact]
    public void ACountdownOnlyTravelsWithTheCancellationAndMustNotBeEmpty()
    {
        var id = Guid.NewGuid();

        PcValidator.Power(new PcPowerRequest("CANCEL_SHUTDOWN", null, id)).Should().BeEmpty();
        PcValidator.Power(new PcPowerRequest("CANCEL_SHUTDOWN", null, Guid.Empty)).Should().ContainKey("countdownId");
        PcValidator.Power(new PcPowerRequest("CANCEL_SHUTDOWN", null, null)).Should().BeEmpty();
        PcValidator.Power(new PcPowerRequest("SHUTDOWN", true, id)).Should().ContainKey("countdownId");
        PcValidator.Power(new PcPowerRequest("LOCK", null, id)).Should().ContainKey("countdownId");
        PcValidator.Power(new PcPowerRequest("LOCK", null, Guid.Empty)).Should().ContainKey("countdownId");
    }

    [Fact]
    public void ACountdownOnAnUnknownActionReportsBothTheActionAndTheCountdown() =>
        PcValidator.Power(new PcPowerRequest("NOPE", null, Guid.NewGuid())).Keys.Should().BeEquivalentTo("action", "countdownId");

    [Fact]
    public void ACountdownOnAnUnconfirmedActionReportsBothTheConfirmationAndTheCountdown() =>
        PcValidator.Power(new PcPowerRequest("RESTART", false, Guid.NewGuid())).Keys.Should().BeEquivalentTo("confirm", "countdownId");

    // ---- os limites publicados ----

    [Fact]
    public void ThePublishedLimitsMatchTheContract()
    {
        PcValidator.MaxPointer.Should().Be(2000);
        PcValidator.MaxScroll.Should().Be(1200);
        PcValidator.MaxTextLength.Should().Be(200);
        PcValidator.MaxModifiers.Should().Be(4);
        PcValidator.MaxClickModifiers.Should().Be(3);
        PcValidator.MaxSteps.Should().Be(10);
        PcValidator.MaxKeyRepeat.Should().Be(50);
        PcValidator.MaxErase.Should().Be(200);
        PcValidator.MaxGapMs.Should().Be(400);
        PcValidator.MaxZoomSteps.Should().Be(12);
        PcValidator.MaxVolumeLevel.Should().Be(100);
        PcValidator.EpochLength.Should().Be(16);
        PcValidator.MaxClipboardLength.Should().Be(5000);
    }
}
