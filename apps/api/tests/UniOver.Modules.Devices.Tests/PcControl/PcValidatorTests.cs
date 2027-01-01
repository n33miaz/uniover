using AwesomeAssertions;
using UniOver.Modules.Devices.Features.GetModuleInfo;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcValidatorTests
{
    [Theory]
    [InlineData(0, 0, true)]
    [InlineData(2000, -2000, true)]
    [InlineData(2001, 0, false)]
    [InlineData(0, -2001, false)]
    public void Pointer_RespectsTheLimitsOfTheContract(int dx, int dy, bool valid) =>
        PcValidator.Pointer(new PcPointerRequest(dx, dy, null, null)).Count.Should().Be(valid ? 0 : 1);

    [Fact]
    public void Pointer_NeedsBothAxes_AndLimitsTheScroll()
    {
        PcValidator.Pointer(new PcPointerRequest(1, null, null, null)).Should().ContainKey("dy");
        PcValidator.Pointer(new PcPointerRequest(null, null, null, null)).Should().HaveCount(2);
        PcValidator.Pointer(new PcPointerRequest(1, 1, 1201, null)).Should().ContainKey("scrollX");
        PcValidator.Pointer(new PcPointerRequest(1, 1, null, -1201)).Should().ContainKey("scrollY");
        PcValidator.Pointer(new PcPointerRequest(1, 1, 1200, -1200)).Should().BeEmpty();
        PcValidator.Pointer(null).Should().HaveCount(2);
    }

    [Fact]
    public void Pointer_AcceptsAnOptionalSequenceThatIsNotNegative()
    {
        PcValidator.Pointer(new PcPointerRequest(1, 1, null, null, 0)).Should().BeEmpty();
        PcValidator.Pointer(new PcPointerRequest(1, 1, null, null, int.MaxValue)).Should().BeEmpty();
        PcValidator.Pointer(new PcPointerRequest(1, 1, null, null, null)).Should().BeEmpty();
        PcValidator.Pointer(new PcPointerRequest(1, 1, null, null, -1)).Should().ContainKey("seq");
    }

    [Fact]
    public void Click_AcceptsOnlyTheClosedLists()
    {
        PcValidator.Click(new PcClickRequest("LEFT", null)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("RIGHT", "DOUBLE")).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("left", null)).Should().ContainKey("button");
        PcValidator.Click(new PcClickRequest("LEFT", "TRIPLE")).Should().ContainKey("action");
        PcValidator.Click(null).Should().ContainKey("button");
    }

    [Fact]
    public void Key_AcceptsOnlyTheClosedListAndNeverRepeatsAModifier()
    {
        PcValidator.Key(new PcKeyRequest("C", ["CTRL"])).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("ENTER", null)).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("F13", null)).Should().ContainKey("key");
        PcValidator.Key(new PcKeyRequest("c", null)).Should().ContainKey("key");
        PcValidator.Key(new PcKeyRequest("C", ["CTRL", "CTRL"])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("C", ["META"])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("C", [null!])).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("C", ["CTRL", "ALT", "SHIFT", "WIN", "CTRL"])).Should().ContainKey("modifiers");
    }

    [Theory]
    [InlineData("D0")]
    [InlineData("D9")]
    [InlineData("MINUS")]
    [InlineData("EQUALS")]
    [InlineData("COMMA")]
    [InlineData("PERIOD")]
    [InlineData("INSERT")]
    [InlineData("PRINT_SCREEN")]
    [InlineData("APPS")]
    [InlineData("WIN")]
    [InlineData("CAPS_LOCK")]
    public void Key_AcceptsTheKeysOnlyTheV2Has(string key) =>
        PcValidator.Key(new PcKeyRequest(key, null)).Should().BeEmpty();

    [Fact]
    public void Key_RepeatIsBetweenOneAndFifty()
    {
        PcValidator.Key(new PcKeyRequest("BACKSPACE", null, 1)).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("BACKSPACE", null, 50)).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("BACKSPACE", null, 0)).Should().ContainKey("repeat");
        PcValidator.Key(new PcKeyRequest("BACKSPACE", null, 51)).Should().ContainKey("repeat");
        PcValidator.Key(new PcKeyRequest("BACKSPACE", null, -3)).Should().ContainKey("repeat");
    }

    [Fact]
    public void Key_HoldingAndReleasingOnlyWorksForAloneModifiers()
    {
        PcValidator.Key(new PcKeyRequest("ALT", null, null, "DOWN")).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("WIN", null, null, "UP")).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("ALT", null, null, "PRESS")).Should().BeEmpty();
        PcValidator.Key(new PcKeyRequest("ALT", null, null, "HOLD")).Should().ContainKey("action");
        PcValidator.Key(new PcKeyRequest("A", null, null, "DOWN")).Should().ContainKey("action");
        PcValidator.Key(new PcKeyRequest("TAB", null, null, "UP")).Should().ContainKey("action");
        PcValidator.Key(new PcKeyRequest("ALT", ["SHIFT"], null, "DOWN")).Should().ContainKey("modifiers");
        PcValidator.Key(new PcKeyRequest("ALT", null, 3, "DOWN")).Should().ContainKey("repeat");
    }

    [Theory]
    [InlineData("olá, mundo", true)]
    [InlineData("a", true)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("linha1\nlinha2", true)]
    [InlineData("tab\taqui", true)]
    [InlineData("linha1\r\nlinha2", false)]
    [InlineData("controle\u0085c1", false)]
    [InlineData("sino\u0007", false)]
    public void Text_NeedsSomethingWithoutControlCharacters(string? text, bool valid) =>
        PcValidator.Text(new PcTextRequest(text)).Count.Should().Be(valid ? 0 : 1);

    [Fact]
    public void Text_CountsCharactersNotUtf16Units()
    {
        // 200 emojis são 400 unidades UTF-16, mas 200 caracteres: o contrato conta caracteres.
        PcValidator.Text(new PcTextRequest(string.Concat(Enumerable.Repeat("\U0001F600", 200)))).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest(string.Concat(Enumerable.Repeat("\U0001F600", 201)))).Should().ContainKey("text");
        PcValidator.Text(new PcTextRequest(new string('x', 201))).Should().ContainKey("text");
    }

    [Fact]
    public void Click_ModifiersAndGapFollowTheContractOfTheV2()
    {
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["CTRL", "SHIFT"], 120)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", "DOUBLE", null, null, ["ALT"], 0)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["CTRL", "CTRL"], null)).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["META"], null)).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["WIN"], null)).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["CTRL", "ALT", "SHIFT"], null)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["CTRL", "ALT", "SHIFT", "CTRL"], null)).Should().ContainKey("modifiers");
        PcValidator.MaxClickModifiers.Should().Be(3);
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, ["CTRL", "ALT", "SHIFT", "WIN", "CTRL"], null)).Should().ContainKey("modifiers");
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, null, 400)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, null, 401)).Should().ContainKey("gapMs");
        PcValidator.Click(new PcClickRequest("LEFT", null, null, null, null, -1)).Should().ContainKey("gapMs");
    }

    [Theory]
    [InlineData("DOWN")]
    [InlineData("UP")]
    public void Click_HoldingTheButtonNeverTakesAModifierOrAGap(string action)
    {
        PcValidator.Click(new PcClickRequest("LEFT", action, null, null, ["CTRL"], null)).Should().ContainKey("action");
        PcValidator.Click(new PcClickRequest("LEFT", action, null, null, null, 100)).Should().ContainKey("action");
        PcValidator.Click(new PcClickRequest("LEFT", action, null, null, null, 0)).Should().BeEmpty();
        PcValidator.Click(new PcClickRequest("LEFT", action)).Should().BeEmpty();
    }

    [Fact]
    public void Text_V2CanEraseAndPressAKeyWithoutText()
    {
        PcValidator.Text(new PcTextRequest(null, null, null, 3, null)).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest("", null, null, null, "ENTER")).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest("abc", null, null, 200, "TAB")).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest(null, null, null, 0, null)).Should().ContainKey("text");
        PcValidator.Text(new PcTextRequest(null, null, null, 201, null)).Should().ContainKey("erase");
        PcValidator.Text(new PcTextRequest("a", null, null, -1, null)).Should().ContainKey("erase");
        PcValidator.Text(new PcTextRequest("a", null, null, null, "ESCAPE")).Should().ContainKey("key");
        PcValidator.Text(new PcTextRequest("a\nb", null, null, 1, "ENTER")).Should().BeEmpty();
        PcValidator.Text(new PcTextRequest("a\rb", null, null, 1, "ENTER")).Should().ContainKey("text");
    }

    [Fact]
    public void Media_LimitsTheStepsAndTheActions()
    {
        PcValidator.Media(new PcMediaRequest("VOLUME_UP", 10)).Should().BeEmpty();
        PcValidator.Media(new PcMediaRequest("MUTE", null)).Should().BeEmpty();
        PcValidator.Media(new PcMediaRequest("VOLUME_UP", 11)).Should().ContainKey("steps");
        PcValidator.Media(new PcMediaRequest("VOLUME_UP", 0)).Should().ContainKey("steps");
        PcValidator.Media(new PcMediaRequest("EJECT", null)).Should().ContainKey("action");
    }

    [Theory]
    [InlineData("LOCK", null, true)]
    [InlineData("LOCK", false, true)]
    [InlineData("CANCEL_SHUTDOWN", null, true)]
    [InlineData("SLEEP", null, false)]
    [InlineData("SLEEP", false, false)]
    [InlineData("SLEEP", true, true)]
    [InlineData("SHUTDOWN", null, false)]
    [InlineData("SHUTDOWN", false, false)]
    [InlineData("SHUTDOWN", true, true)]
    [InlineData("HIBERNATE", null, false)]
    [InlineData("HIBERNATE", true, true)]
    [InlineData("RESTART", null, false)]
    [InlineData("RESTART", false, false)]
    [InlineData("RESTART", true, true)]
    [InlineData("LOGOFF", null, false)]
    [InlineData("LOGOFF", true, true)]
    [InlineData("MONITOR_OFF", null, true)]
    [InlineData("REBOOT", true, false)]
    [InlineData("restart", true, false)]
    [InlineData(null, true, false)]
    public void Power_AskingToSleepOrShutDownNeedsTheExplicitConfirmation(string? action, bool? confirm, bool valid) =>
        PcValidator.Power(new PcPowerRequest(action, confirm)).Count.Should().Be(valid ? 0 : 1);

    [Theory]
    [InlineData("CANCEL_SHUTDOWN", null, true)]
    [InlineData("SHUTDOWN", true, false)]
    [InlineData("LOCK", null, false)]
    public void Power_OnlyTheCancelCarriesTheCountdownOnScreen(string action, bool? confirm, bool valid)
    {
        PcValidator.Power(new PcPowerRequest(action, confirm, Guid.CreateVersion7())).Count.Should().Be(valid ? 0 : 1);
        PcValidator.Power(new PcPowerRequest("CANCEL_SHUTDOWN", null, Guid.Empty)).Should().ContainKey("countdownId");
        GetModuleInfoHandler.AgentFeatures.Should().Contain("pc.power.cancel.v1");
    }

    [Theory]
    [InlineData("olá, mundo", true)]
    [InlineData("linha 1\r\nlinha 2\tfim", true)]
    [InlineData("", false)]
    [InlineData(null, false)]
    [InlineData("a\u0000b", false)]
    [InlineData("a\u001bb", false)]
    [InlineData("a\u007fb", false)]
    public void Clipboard_AcceptsTextWithTabsAndLineBreaks_ButNoOtherControlCharacter(string? text, bool valid) =>
        PcValidator.Clipboard(new PcClipboardWriteRequest(text)).Count.Should().Be(valid ? 0 : 1);

    [Fact]
    public void Clipboard_AcceptsUpToTheContractLimit()
    {
        PcValidator.Clipboard(new PcClipboardWriteRequest(new string('x', PcValidator.MaxClipboardLength))).Should().BeEmpty();
        PcValidator.Clipboard(new PcClipboardWriteRequest(new string('x', PcValidator.MaxClipboardLength + 1))).Should().ContainKey("text");
        PcValidator.Clipboard(null).Should().ContainKey("text");
    }
}
