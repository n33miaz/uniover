using AwesomeAssertions;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Adapters;

/// <summary>As linhas da trilha da TV que um aviso de uso do canal direto vira: só somas, nunca uma tecla por linha nem texto livre.</summary>
public class TvDirectUsedHandlerTests
{
    private static readonly DateTimeOffset At = new(2026, 10, 21, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid User = Guid.Parse("11111111-1111-7111-8111-111111111111");
    private static readonly Guid Tv = Guid.Parse("22222222-2222-7222-8222-222222222222");

    private static TvDirectUsed Use(int keys, int texts, string reason, string? ip = null, string? userAgent = null) =>
        new(Guid.Parse("33333333-3333-7333-8333-333333333333"), At, User, Tv, "pc-casa", keys, texts, reason, ip, userAgent);

    [Fact]
    public void TheOpening_IsOneKeyRow_WithTheClient_AndTheInstantOfTheEvent()
    {
        var entry = TvDirectUsedHandler.EntriesFor(Use(0, 0, TvDirectUsed.OpenedReason, "203.0.113.7", "navegador/1.0")).Should().ContainSingle().Subject;

        entry.Command.Should().Be(TvCommandNames.Key);
        entry.Detail.Should().Be("via=direct opened");
        entry.UserId.Should().Be(User);
        entry.TvId.Should().Be(Tv);
        entry.AgentId.Should().Be("pc-casa");
        entry.OccurredAt.Should().Be(At);
        entry.Ip.Should().Be("203.0.113.7");
        entry.UserAgent.Should().Be("navegador/1.0");
    }

    [Fact]
    public void TheClosing_IsOneRowForTheKeys_AndOneForTheTexts_OnlyWhenThereWasSomething()
    {
        TvDirectUsedHandler.EntriesFor(Use(42, 2, "idle")).Select(e => (e.Command, e.Detail)).Should().Equal(
            (TvCommandNames.Key, "via=direct count=42 reason=idle"),
            (TvCommandNames.Text, "via=direct count=2 reason=idle"));
        TvDirectUsedHandler.EntriesFor(Use(7, 0, "requested")).Should().ContainSingle().Which.Command.Should().Be(TvCommandNames.Key);
        TvDirectUsedHandler.EntriesFor(Use(0, 1, "requested")).Should().ContainSingle().Which.Command.Should().Be(TvCommandNames.Text);
        TvDirectUsedHandler.EntriesFor(Use(0, 0, "idle")).Should().BeEmpty();
    }

    [Theory]
    [InlineData("Idle")]
    [InlineData("idle; drop")]
    [InlineData("")]
    [InlineData("a_reason_longer_than_twenty")]
    [InlineData("idle\n")]
    [InlineData("idle\r\n")]
    public void AReasonOutsideTheContract_IsWrittenAsClosed(string reason)
    {
        TvDirectUsedHandler.EntriesFor(Use(1, 0, reason)).Should().ContainSingle()
            .Which.Detail.Should().Be("via=direct count=1 reason=closed");
    }

    [Theory]
    [InlineData("idle timeout")]
    [InlineData(" idle")]
    [InlineData("idle ")]
    [InlineData("IDLE")]
    [InlineData("idle-timeout")]
    [InlineData("idle1")]
    [InlineData("idle=1")]
    [InlineData("idle reason=x")]
    [InlineData("ociosoç")]
    [InlineData("<script>")]
    [InlineData("a_reason_with_21_chars_")]
    public void AReasonWithSpacesSymbolsOrCapitals_FallsBackToClosed(string reason)
    {
        var entry = TvDirectUsedHandler.EntriesFor(Use(3, 0, reason)).Should().ContainSingle().Subject;

        entry.Detail.Should().Be("via=direct count=3 reason=closed");
        entry.Detail.Should().NotContain(reason.Trim());
    }

    [Theory]
    [InlineData("a")]
    [InlineData("_")]
    [InlineData("idle_timeout")]
    [InlineData("abcdefghijklmnopqrst")]
    public void AReasonWithinTheContract_IsKeptAsIs(string reason)
    {
        TvDirectUsedHandler.EntriesFor(Use(1, 0, reason)).Should().ContainSingle()
            .Which.Detail.Should().Be($"via=direct count=1 reason={reason}");
    }

    [Fact]
    public void AMixedClosing_WithAReasonOutsideTheContract_WritesBothRowsAsClosed()
    {
        TvDirectUsedHandler.EntriesFor(Use(5, 3, "Idle now!")).Select(e => (e.Command, e.Detail)).Should().Equal(
            (TvCommandNames.Key, "via=direct count=5 reason=closed"),
            (TvCommandNames.Text, "via=direct count=3 reason=closed"));
    }

    [Fact]
    public void ATextOnlyClosing_WithAReasonOutsideTheContract_WritesOneTextRowAsClosed()
    {
        var entry = TvDirectUsedHandler.EntriesFor(Use(0, 4, "bad reason")).Should().ContainSingle().Subject;

        entry.Command.Should().Be(TvCommandNames.Text);
        entry.Detail.Should().Be("via=direct count=4 reason=closed");
    }

    [Fact]
    public void AMixedClosing_CarriesTheSameClientAndInstantOnBothRows()
    {
        var entries = TvDirectUsedHandler.EntriesFor(Use(2, 2, "requested", "203.0.113.7", "navegador/1.0"));

        entries.Should().HaveCount(2);
        entries.Should().OnlyContain(e => e.UserId == User && e.TvId == Tv && e.AgentId == "pc-casa" && e.OccurredAt == At
            && e.Ip == "203.0.113.7" && e.UserAgent == "navegador/1.0");
    }

    [Fact]
    public void ANullReason_FromTheOutbox_IsWrittenAsClosed()
    {
        TvDirectUsedHandler.EntriesFor(Use(1, 0, null!)).Should().ContainSingle()
            .Which.Detail.Should().Be("via=direct count=1 reason=closed");
    }
}
