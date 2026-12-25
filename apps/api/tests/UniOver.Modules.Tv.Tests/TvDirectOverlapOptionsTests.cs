using AwesomeAssertions;

namespace UniOver.Modules.Tv.Tests;

/// <summary>For how long the closing of a replaced direct channel is waited for.</summary>
public sealed class TvDirectOverlapOptionsTests
{
    [Fact]
    public void TheDefault_IsFifteenSeconds() => new TvModuleOptions().DirectOverlap.Should().Be(TimeSpan.FromSeconds(15));

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(60, true)]
    [InlineData(61, false)]
    public void TheOverlap_IsShort(int seconds, bool valid) =>
        TvModuleOptions.IsValid(new TvModuleOptions { DirectOverlapSeconds = seconds }).Should().Be(valid);
}
