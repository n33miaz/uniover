using AwesomeAssertions;

namespace UniOver.Modules.Devices.Tests.Features;

public sealed class PairingClientCapOptionsTests
{
    [Fact]
    public void PerClientCap_DefaultsBelowTheGlobalCap()
    {
        var pairing = new PairingOptions();

        pairing.MaxActivePerClient.Should().Be(2);
        pairing.MaxActivePerClient.Should().BeLessThan(pairing.MaxActive, "one client must not be able to fill every open slot");
    }

    [Theory]
    [InlineData(0, false)]
    [InlineData(-1, false)]
    [InlineData(1, true)]
    [InlineData(5, true)]
    public void PerClientCap_MustBePositive(int value, bool valid)
    {
        var options = new DevicesModuleOptions();
        options.Pairing.MaxActivePerClient = value;

        DevicesModuleOptions.IsValid(options).Should().Be(valid);
    }
}
