using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: o texto e a escolha entre as versões do contrato.</summary>
public sealed class PcMessagesEdgeTextTests
{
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
}
