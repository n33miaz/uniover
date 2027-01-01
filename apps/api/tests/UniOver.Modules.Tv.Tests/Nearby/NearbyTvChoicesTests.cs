using AwesomeAssertions;
using UniOver.Modules.Tv.Features.Nearby;

namespace UniOver.Modules.Tv.Tests.Nearby;

public sealed class NearbyTvChoicesTests
{
    private const string Pc = "pc-varanda";
    private const string First = "a1b2c3d4e5f60718";
    private const string Second = "f0e1d2c3b4a59687";

    private static readonly Guid _person = Guid.NewGuid();
    private static readonly Guid _another = Guid.NewGuid();

    private readonly FakeTimeProvider _time = new(new DateTimeOffset(2026, 12, 31, 12, 0, 0, TimeSpan.Zero));
    private readonly NearbyTvChoices _choices;

    public NearbyTvChoicesTests() => _choices = new NearbyTvChoices(_time);

    private void Select(string tvId, Guid? userId = null) => _choices.Switched(_choices.Begin(Pc, userId ?? _person), tvId);

    private void Search(Guid userId, params string[] controlled) => _choices.Saw(Pc, userId, _choices.Mark(Pc), controlled);

    [Fact]
    public void OfTwoSwitchesAtOnce_OnlyTheLastOneCounts_WhateverTheOrderOfTheAnswers()
    {
        var former = _choices.Begin(Pc, _person);
        var last = _choices.Begin(Pc, _person);

        _choices.IsCurrent(former).Should().BeFalse();
        _choices.Switched(former, First);
        _choices.Of(Pc, _person).Should().BeNull("the last switch has no answer yet");
        _choices.IsCurrent(last).Should().BeTrue();
        _choices.Switched(last, Second);
        _choices.Of(Pc, _person).Should().Be(Second);

        _choices.Stayed(former);
        _choices.Forget(former);
        _choices.Of(Pc, _person).Should().Be(Second);
    }

    [Fact]
    public void ASwitchThatOverlappedAnother_DoesNotBringBackWhatTheOtherPutInDoubt()
    {
        Select(First);
        _choices.Begin(Pc, _person);
        var last = _choices.Begin(Pc, _person);

        _choices.Stayed(last);

        _choices.Of(Pc, _person).Should().BeNull();
    }

    [Fact]
    public void ASwitch_IsForgottenWhenInDoubt_AndTheFormerChoiceReturnsWhenThePcStayed()
    {
        Select(First);

        var refused = _choices.Begin(Pc, _person);
        _choices.Stayed(refused);
        _choices.Forget(refused);
        _choices.Of(Pc, _person).Should().Be(First);

        _choices.Forget(_choices.Begin(Pc, _person));
        _choices.Of(Pc, _person).Should().BeNull();
    }

    [Fact]
    public void TheChoice_IsOfTheAccountAndOfThePc_AndExpires()
    {
        Select(First);

        _choices.Of(Pc, _another).Should().BeNull();
        _choices.Of("outro-pc", _person).Should().BeNull();

        _time.Advance(NearbyTvChoices.Lifetime);
        _choices.Of(Pc, _person).Should().BeNull();
    }

    [Fact]
    public void WithoutASwitch_TheOnlyTvTheSearchSawControlled_IsTheChoice()
    {
        Search(_person, First);
        _choices.Of(Pc, _person).Should().Be(First);
        _choices.Of(Pc, _another).Should().BeNull();

        Search(_person, First, Second);
        _choices.Of(Pc, _person).Should().BeNull("two of them leave a doubt");

        Search(_person);
        _choices.Of(Pc, _person).Should().BeNull();
    }

    [Fact]
    public void ALaterSearch_PutsTheSelectedTvInDoubtOnlyWhenItSawAnother()
    {
        Select(First);

        Search(_person);
        _choices.Of(Pc, _person).Should().Be(First, "the connector is restarting");
        Search(_another, Second);
        _choices.Of(Pc, _person).Should().BeNull();
        Search(_person, First);
        _choices.Of(Pc, _person).Should().Be(First);
    }

    [Fact]
    public void ASearchThatASwitchCrossed_SaysNothing()
    {
        var before = _choices.Mark(Pc);
        var attempt = _choices.Begin(Pc, _person);
        var during = _choices.Mark(Pc);
        _choices.Saw(Pc, _person, during, [Second]);
        _choices.Switched(attempt, First);

        _choices.Saw(Pc, _person, before, [Second]);
        _choices.Saw(Pc, _person, during, [Second]);

        _choices.Of(Pc, _person).Should().Be(First);
    }

    [Fact]
    public void TheSavedTvThatLostThePc_MayBecomeTheChosenOne_OnlyForWhoChose_AndWhileTheChoiceHolds()
    {
        var tv = Guid.NewGuid();
        var attempt = _choices.Begin(Pc, _person);
        _choices.Leaves(attempt, tv);
        _choices.ReplacementOf(Pc, _person, tv).Should().BeNull("the PC did not answer");

        _choices.Switched(attempt, First);

        _choices.ReplacementOf(Pc, _person, tv).Should().Be(First);
        _choices.ReplacementOf(Pc, _another, tv).Should().BeNull();
        _choices.ReplacementOf(Pc, _person, Guid.NewGuid()).Should().BeNull();
        _choices.ReplacementOf("outro-pc", _person, tv).Should().BeNull();
        Search(_person, Second);
        _choices.ReplacementOf(Pc, _person, tv).Should().BeNull("the PC was seen on another TV");
        Search(_person, First);
        _choices.ReplacementOf(Pc, _person, tv).Should().Be(First);
        _time.Advance(NearbyTvChoices.Lifetime);
        _choices.ReplacementOf(Pc, _person, tv).Should().BeNull();
    }

    [Fact]
    public void TheSavedTvThatLostThePc_IsRememberedThroughALostAnswer_UntilThePcHasASavedTvAgain()
    {
        var tv = Guid.NewGuid();
        var lost = _choices.Begin(Pc, _person);
        _choices.Leaves(lost, tv);
        _choices.Forget(lost);
        _choices.ReplacementOf(Pc, _person, tv).Should().BeNull("nobody knows which TV the PC drives");

        Select(First);
        _choices.ReplacementOf(Pc, _person, tv).Should().Be(First);

        _choices.Settle(Pc);
        _choices.ReplacementOf(Pc, _person, tv).Should().BeNull();
        _choices.Of(Pc, _person).Should().Be(First);
    }

    [Fact]
    public void TheSavedTvOfAPcThatStayed_LostNothing()
    {
        var tv = Guid.NewGuid();
        var refused = _choices.Begin(Pc, _person);
        _choices.Leaves(refused, tv);
        _choices.Stayed(refused);

        Select(First);

        _choices.ReplacementOf(Pc, _person, tv).Should().BeNull();
    }
}
