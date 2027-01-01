using AwesomeAssertions;
using UniOver.Modules.Devices.Features.Agents;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class RestartOptionsTests
{
    [Fact]
    public void Defaults_AreTheShortWaitsOfTheDecision()
    {
        var options = new DevicesTransportOptions();

        options.ImmediateReconnectWait.Should().Be(TimeSpan.FromSeconds(5));
        options.ReplyHold.Should().Be(TimeSpan.FromSeconds(5));
        options.DrainWait.Should().Be(TimeSpan.FromSeconds(5));
        DevicesTransportOptions.IsValid(options).Should().BeTrue();
    }

    [Theory]
    [InlineData(-1, 5, 5)]
    [InlineData(5, -1, 5)]
    [InlineData(5, 5, -1)]
    [InlineData(61, 5, 5)]
    public void ValuesThatWouldBreakTheTransport_AreRefused(int immediate, int hold, int drain)
    {
        var options = new DevicesTransportOptions
        {
            ImmediateReconnectWaitSeconds = immediate,
            ReplyHoldSeconds = hold,
            DrainWaitSeconds = drain,
        };

        DevicesTransportOptions.IsValid(options).Should().BeFalse();
    }
}
