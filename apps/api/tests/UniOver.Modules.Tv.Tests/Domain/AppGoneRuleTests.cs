using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

/// <summary>When an app that is missing from the lists of a TV counts as gone.</summary>
public sealed class AppGoneRuleTests
{
    private static readonly DateTimeOffset _now = new(2026, 12, 30, 20, 0, 0, TimeSpan.Zero);
    private static readonly AppGoneRule _rule = new TvModuleOptions().AppGone;
    private static readonly IncomingApp[] _both = [new("a.one", "One"), new("b.two", "Two")];

    private static IReadOnlyList<Shortcut> Stored() => ShortcutCatalog.Merge([], _both, _now).Added;

    [Fact]
    public void TheDefault_IsTwoListsTenMinutesApart() => _rule.Should().Be(new AppGoneRule(2, TimeSpan.FromMinutes(10)));

    [Fact]
    public void AnEmptyList_ChangesNothing()
    {
        var stored = Stored();

        ShortcutCatalog.Merge(stored, [], _now, gone: new AppGoneRule(1, TimeSpan.Zero)).Changed.Should().BeFalse();

        stored.Should().OnlyContain(s => s.Installed && s.MissedAt == null);
    }

    [Fact]
    public void WithoutTheRule_NoListRemovesAnApp()
    {
        var stored = Stored();

        for (var i = 0; i < 5; i++) ShortcutCatalog.Merge(stored, _both[..1], _now.AddHours(i)).Changed.Should().BeFalse();

        stored.Should().OnlyContain(s => s.Installed);
    }

    [Theory]
    [InlineData(9, true)]
    [InlineData(10, false)]
    public void TheSecondList_CountsOnlyAfterTheGap(int minutes, bool installed)
    {
        var stored = Stored();
        ShortcutCatalog.Merge(stored, _both[..1], _now, gone: _rule).Changed.Should().BeTrue("the count has to be saved");

        ShortcutCatalog.Merge(stored, _both[..1], _now.AddMinutes(minutes), gone: _rule);

        stored[0].Installed.Should().BeTrue();
        stored[1].Installed.Should().Be(installed);
    }

    [Fact]
    public void AListThatHasTheApp_ClearsTheCount_EvenFromATvThatIsOff()
    {
        var stored = Stored();
        ShortcutCatalog.Merge(stored, _both[..1], _now, gone: _rule);

        ShortcutCatalog.Merge(stored, _both, _now.AddMinutes(5)).Changed.Should().BeTrue();
        ShortcutCatalog.Merge(stored, _both[..1], _now.AddMinutes(20), gone: _rule);

        stored[1].Installed.Should().BeTrue();
        stored[1].UpdatedAt.Should().Be(_now, "counting is not a change of the app");
    }

    [Fact]
    public void TheCount_DoesNotGoToAnotherTv()
    {
        var stored = Stored();
        ShortcutCatalog.Merge(stored, _both[..1], _now, gone: _rule);

        stored[1].CopyTo(Guid.CreateVersion7(), 1).MissedAt.Should().BeNull();
        stored[1].MissedAt.Should().Equal(_now);
    }

    [Theory]
    [InlineData("on", "hot", null, true)]
    [InlineData("on", "hibernating", null, true)]
    [InlineData("on", "waking", null, false)]
    [InlineData("on", "disconnected", null, false)]
    [InlineData("on", "not_paired", null, false)]
    [InlineData("on", "hot", "standby", false)]
    [InlineData("on", "hot", "sleep", false)]
    [InlineData("on", "hot", "off", false)]
    [InlineData("off", "hot", null, false)]
    [InlineData("unknown", "hot", null, false)]
    public void ATvIsOn_OnlyWhenNothingSaysOtherwise(string power, string connection, string? mode, bool on) =>
        new TvStateSnapshot(power, null, null, connection, _now, Mode: mode).IsOn.Should().Be(on);

    [Theory]
    [InlineData(0, 10, false)]
    [InlineData(1, 0, true)]
    [InlineData(10, 1440, true)]
    [InlineData(11, 10, false)]
    [InlineData(2, -1, false)]
    [InlineData(2, 1441, false)]
    public void TheOptions_HaveLimits(int lists, int minutes, bool valid) =>
        TvModuleOptions.IsValid(new TvModuleOptions { AppGoneAfterLists = lists, AppGoneMinimumGapMinutes = minutes }).Should().Be(valid);
}
