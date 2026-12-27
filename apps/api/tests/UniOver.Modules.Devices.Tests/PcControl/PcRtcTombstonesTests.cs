using AwesomeAssertions;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcRtcTombstonesTests
{
    private static readonly DateTimeOffset Now = new(2026, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private readonly PcRtcTombstones _tombstones = new();

    [Fact]
    public void Contains_HoldsTheSessionUntilItsMemoryEnds()
    {
        var sessionId = Guid.NewGuid();
        _tombstones.Remember(sessionId, Now);

        _tombstones.Contains(sessionId, Now + PcRtcSessions.TombstoneMemory - TimeSpan.FromTicks(1)).Should().BeTrue();
        _tombstones.Contains(sessionId, Now + PcRtcSessions.TombstoneMemory).Should().BeFalse();
        _tombstones.Contains(Guid.NewGuid(), Now).Should().BeFalse();
    }

    [Fact]
    public void Remember_PastTheLimit_ForgetsTheOldestFirst()
    {
        var oldest = Guid.NewGuid();
        var second = Guid.NewGuid();
        _tombstones.Remember(oldest, Now);
        _tombstones.Remember(second, Now.AddTicks(1));
        for (var i = 2; i <= PcRtcSessions.MaxTombstones; i++)
        {
            _tombstones.Remember(Guid.NewGuid(), Now.AddTicks(i));
        }

        var later = Now.AddSeconds(1);
        _tombstones.Contains(oldest, later).Should().BeFalse();
        _tombstones.Contains(second, later).Should().BeTrue();
    }
}
