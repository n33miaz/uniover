using AwesomeAssertions;
using UniOver.Modules.Devices.Features.UnlockApproval;
using UniOver.Tests.Support;

namespace UniOver.Modules.Devices.Tests;

public class UnlockAttemptLimiterTests
{
    private readonly FakeTimeProvider _time = new(new DateTimeOffset(2026, 1, 1, 12, 0, 0, TimeSpan.Zero));
    private readonly UnlockAttemptLimiter _limiter;

    public UnlockAttemptLimiterTests() => _limiter = new UnlockAttemptLimiter(_time);

    [Fact]
    public void Attempts_UpToTheLimit_AreAcceptedAndTheNextOneRefused()
    {
        var id = Guid.NewGuid();

        bool[] results = [_limiter.TryTakePerson(id, 3), _limiter.TryTakePerson(id, 3), _limiter.TryTakePerson(id, 3), _limiter.TryTakePerson(id, 3)];

        results.Should().Equal(true, true, true, false);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void NonPositiveLimit_RefusesWithoutUsingTheWindow(int limit)
    {
        var id = Guid.NewGuid();

        _limiter.TryTakePerson(id, limit).Should().BeFalse();
        _limiter.TryTakePc(id, limit).Should().BeFalse();

        _limiter.TryTakePerson(id, 1).Should().BeTrue();
        _limiter.TryTakePc(id, 1).Should().BeTrue();
    }

    [Fact]
    public void Limits_AreSeparatePerKindAndPerId()
    {
        var id = Guid.NewGuid();
        _limiter.TryTakePerson(id, 1).Should().BeTrue();

        _limiter.TryTakePc(id, 1).Should().BeTrue("a PC and a person with the same id do not share a count");
        _limiter.TryTakePerson(Guid.NewGuid(), 1).Should().BeTrue();
        _limiter.TryTakePc(Guid.NewGuid(), 1).Should().BeTrue();

        _limiter.TryTakePerson(id, 1).Should().BeFalse();
        _limiter.TryTakePc(id, 1).Should().BeFalse();
    }

    [Fact]
    public void Window_EndsExactlyOneMinuteAfterTheFirstAttempt()
    {
        var id = Guid.NewGuid();
        _limiter.TryTakePc(id, 1).Should().BeTrue();

        _time.Advance(TimeSpan.FromMinutes(1) - TimeSpan.FromTicks(1));
        _limiter.TryTakePc(id, 1).Should().BeFalse();

        _time.Advance(TimeSpan.FromTicks(1));
        _limiter.TryTakePc(id, 1).Should().BeTrue();
        _limiter.TryTakePc(id, 1).Should().BeFalse("the new window counts again");
    }

    [Fact]
    public void LaterAndRefusedAttempts_DoNotExtendTheWindow()
    {
        var id = Guid.NewGuid();
        _limiter.TryTakePerson(id, 2).Should().BeTrue();
        _time.Advance(TimeSpan.FromSeconds(30));
        _limiter.TryTakePerson(id, 2).Should().BeTrue();
        _time.Advance(TimeSpan.FromSeconds(29));
        _limiter.TryTakePerson(id, 2).Should().BeFalse();

        _time.Advance(TimeSpan.FromSeconds(1));

        _limiter.TryTakePerson(id, 2).Should().BeTrue();
        _limiter.TryTakePerson(id, 2).Should().BeTrue();
        _limiter.TryTakePerson(id, 2).Should().BeFalse();
    }

    [Fact]
    public void ExpiryOfOneWindow_KeepsTheOthersCounting()
    {
        var older = Guid.NewGuid();
        var newer = Guid.NewGuid();
        _limiter.TryTakePerson(older, 1).Should().BeTrue();
        _time.Advance(TimeSpan.FromSeconds(40));
        _limiter.TryTakePerson(newer, 1).Should().BeTrue();

        _time.Advance(TimeSpan.FromSeconds(20));

        _limiter.TryTakePerson(older, 1).Should().BeTrue();
        _limiter.TryTakePerson(newer, 1).Should().BeFalse();
    }

    [Fact]
    public void ConcurrentAttempts_NeverExceedTheLimit()
    {
        var id = Guid.NewGuid();
        var accepted = 0;

        Parallel.For(0, 1000, _ =>
        {
            if (_limiter.TryTakePc(id, 100))
            {
                Interlocked.Increment(ref accepted);
            }
        });

        accepted.Should().Be(100);
    }
}
