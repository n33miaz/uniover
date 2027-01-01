using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcZoomAndVolumeValidatorTests
{
    [Theory]
    [InlineData(1, true)]
    [InlineData(-1, true)]
    [InlineData(12, true)]
    [InlineData(-12, true)]
    [InlineData(0, false)]
    [InlineData(13, false)]
    [InlineData(-13, false)]
    public void Zoom_AcceptsTwelveStepsEitherWay_ButNeverZero(int steps, bool valid) =>
        PcValidator.Zoom(new PcZoomRequest(steps)).Count.Should().Be(valid ? 0 : 1);

    [Fact]
    public void Zoom_NeedsTheSteps_AndChecksTheNumbering()
    {
        PcValidator.Zoom(new PcZoomRequest(null)).Should().ContainKey("steps");
        PcValidator.Zoom(null).Should().ContainKey("steps");
        PcValidator.Zoom(new PcZoomRequest(2, -1)).Should().ContainKey("seq");
        PcValidator.Zoom(new PcZoomRequest(2, 5, "XYZ")).Should().ContainKey("epoch");
        PcValidator.Zoom(new PcZoomRequest(2, 5, "3fa9c10d7be2465a")).Should().BeEmpty();
    }

    [Theory]
    [InlineData(0, null, true)]
    [InlineData(100, null, true)]
    [InlineData(37, true, true)]
    [InlineData(null, false, true)]
    [InlineData(null, null, false)]
    [InlineData(101, null, false)]
    [InlineData(-1, true, false)]
    public void Volume_AcceptsALevelFromZeroToOneHundredAndOrTheMute_ButNotNothing(int? level, bool? muted, bool valid) =>
        PcValidator.Volume(new PcVolumeRequest(level, muted)).Count.Should().Be(valid ? 0 : 1);

    [Fact]
    public void Volume_NullRequestIsRefused_AndTheNumberingIsChecked()
    {
        PcValidator.Volume(null).Should().ContainKey("level");
        PcValidator.Volume(new PcVolumeRequest(10, null, -1)).Should().ContainKey("seq");
        PcValidator.Volume(new PcVolumeRequest(10, null, 1, "ZZ")).Should().ContainKey("epoch");
    }
}
