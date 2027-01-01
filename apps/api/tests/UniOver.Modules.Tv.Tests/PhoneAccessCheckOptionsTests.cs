using AwesomeAssertions;

namespace UniOver.Modules.Tv.Tests;

/// <summary>How often the permissions of the phones on the PCs are looked at: the default and the limits accepted at the start.</summary>
public class PhoneAccessCheckOptionsTests
{
    [Fact]
    public void TheDefault_IsAMinute() => new TvModuleOptions().PhoneAccessCheck.Should().Be(TimeSpan.FromMinutes(1));

    [Theory]
    [InlineData(0, false)]
    [InlineData(9, false)]
    [InlineData(10, true)]
    [InlineData(3600, true)]
    [InlineData(3601, false)]
    public void TheInterval_HasLimits(int seconds, bool valid) =>
        TvModuleOptions.IsValid(new TvModuleOptions { PhoneAccessCheckSeconds = seconds }).Should().Be(valid);
}
