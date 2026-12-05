using AwesomeAssertions;
using UniOver.Modules.Devices.Contracts.PcControl;

namespace UniOver.Modules.Tv.Tests;

/// <summary>O prazo do inbox da TV: o padrão e os limites aceitos na partida.</summary>
public class TvInboxRetentionOptionsTests
{
    [Fact]
    public void TheDefault_IsThirtyDaysPlusSevenOfMargin()
    {
        var options = new TvModuleOptions();

        options.InboxRetentionDays.Should().Be(TvDirectUsed.RetentionDays + 7);
        options.InboxRetention.Should().Be(TimeSpan.FromDays(37));
        TvModuleOptions.IsValid(options).Should().BeTrue();
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, false)]
    [InlineData(30, false)]
    [InlineData(31, true)]
    [InlineData(3650, true)]
    [InlineData(3651, false)]
    public void TheRetention_MustOutliveTheOutboxCopies(int days, bool valid)
    {
        TvModuleOptions.IsValid(new TvModuleOptions { InboxRetentionDays = days }).Should().Be(valid);
    }
}
