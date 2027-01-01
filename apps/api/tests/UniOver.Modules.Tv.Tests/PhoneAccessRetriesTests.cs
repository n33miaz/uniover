using AwesomeAssertions;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Tests.Support;

namespace UniOver.Modules.Tv.Tests;

/// <summary>When a PC that did not confirm a drop, or a read that failed, is tried again.</summary>
public class PhoneAccessRetriesTests
{
    private const string Pc = "pc-1";

    private static readonly DateTimeOffset Start = new(2027, 1, 1, 12, 0, 0, TimeSpan.Zero);

    private readonly FakeTimeProvider _time = new(Start);

    [Fact]
    public void TheWaits_Grow_AndThenOnlyTheSafetyNetIsLeft()
    {
        var retries = new PhoneAccessRetries(_time);
        var tried = new List<int>();
        retries.Failed(Pc);
        for (var minute = 1; minute <= 24 * 60; minute++)
        {
            _time.Advance(TimeSpan.FromMinutes(1));
            if (retries.TakeDue().Count > 0)
            {
                tried.Add(minute);
                retries.Failed(Pc);
            }
        }

        tried.Should().Equal(1, 6, 21, 81);
        retries.Next.Should().Be(DateTimeOffset.MaxValue);
        retries.IsWaiting(Pc).Should().BeTrue("it was not confirmed");
    }

    [Fact]
    public void WhatIsDone_StartsAgainFromTheFirstWait()
    {
        var retries = new PhoneAccessRetries(_time);
        retries.Failed(Pc);
        retries.Failed(Pc);
        retries.Done(Pc);
        retries.Next.Should().Be(DateTimeOffset.MaxValue);
        retries.IsWaiting(Pc).Should().BeFalse();

        retries.Failed(Pc);

        retries.Next.Should().Be(Start + TimeSpan.FromMinutes(1));
    }

    [Fact]
    public void WhatIsDue_IsTakenOnce_AndEachPcHasItsOwnWait()
    {
        var retries = new PhoneAccessRetries(_time);
        retries.Failed(Pc);
        retries.Failed(Pc);
        retries.Failed("pc-2");

        _time.Advance(TimeSpan.FromMinutes(1));

        retries.TakeDue().Should().Equal("pc-2");
        retries.TakeDue().Should().BeEmpty();
        retries.Next.Should().Be(Start + TimeSpan.FromMinutes(5));
    }
}
