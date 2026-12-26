using AwesomeAssertions;
using UniOver.Modules.Tv.Adapters;

namespace UniOver.Modules.Tv.Tests.Adapters;

public sealed class SharedPcHoldsTests
{
    private const string Pc = "pc-varanda";

    private static readonly Guid _first = Guid.NewGuid();
    private static readonly Guid _second = Guid.NewGuid();

    private readonly FakeTimeProvider _time = new(new DateTimeOffset(2026, 12, 26, 12, 0, 0, TimeSpan.Zero));

    [Fact]
    public void OneAccountHoldsAPcAtATime_UntilTheHoldExpires()
    {
        var holds = new SharedPcHolds(_time);

        holds.TryTake(Pc, _first).Should().BeTrue();
        holds.TryTake(Pc, _second).Should().BeFalse();
        holds.TryTake("outro-pc", _second).Should().BeTrue();

        _time.Advance(SharedPcHolds.Lifetime);
        holds.Of(Pc).Should().BeNull();
        holds.TryTake(Pc, _second).Should().BeTrue();
    }

    [Fact]
    public void TakingAgain_KeepsTheChoice_AndAnAttemptThatFailedPutsItBack()
    {
        var holds = new SharedPcHolds(_time);
        holds.TryTake(Pc, _first);
        holds.Choose(Pc, _first);
        var before = holds.Of(Pc);

        holds.TryTake(Pc, _first).Should().BeTrue();
        holds.Of(Pc)!.ChoseTv.Should().BeTrue();
        holds.Restore(Pc, _first, before);

        holds.Of(Pc).Should().Be(before);
    }

    [Fact]
    public void AFirstAttemptThatFailed_LeavesThePcFree_AndNeverTouchesTheHoldOfAnotherAccount()
    {
        var holds = new SharedPcHolds(_time);
        holds.TryTake(Pc, _first);
        holds.Restore(Pc, _first, before: null);
        holds.Of(Pc).Should().BeNull();

        holds.Choose(Pc, _second);
        holds.Restore(Pc, _first, before: null);

        holds.Of(Pc)!.UserId.Should().Be(_second);
    }

    [Fact]
    public void ATvSeenInASearch_CountsOnlyInTheSameSessionOfTheConnector()
    {
        var holds = new SharedPcHolds(_time);
        var session = Guid.NewGuid();
        holds.IsDriving(Pc, session).Should().BeFalse();

        holds.NoteDriving(Pc, session);

        holds.IsDriving(Pc, session).Should().BeTrue();
        holds.IsDriving(Pc, Guid.NewGuid()).Should().BeFalse();
    }
}
