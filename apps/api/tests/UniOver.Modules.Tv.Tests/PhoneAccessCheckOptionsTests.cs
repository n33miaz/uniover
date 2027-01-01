using AwesomeAssertions;

namespace UniOver.Modules.Tv.Tests;

/// <summary>How often the permissions of the phones on the PCs are looked at: the default and the limits accepted at the start.</summary>
public class PhoneAccessCheckOptionsTests
{
    [Fact]
    public void TheDefault_IsSixHours() => new TvModuleOptions().PhoneAccessCheck.Should().Be(TimeSpan.FromHours(6));

    [Theory]
    [InlineData(0, false)]
    [InlineData(9, false)]
    [InlineData(10, true)]
    [InlineData(1440, true)]
    [InlineData(1441, false)]
    public void TheInterval_HasLimits(int minutes, bool valid) =>
        TvModuleOptions.IsValid(new TvModuleOptions { PhoneAccessCheckMinutes = minutes }).Should().Be(valid);
}
