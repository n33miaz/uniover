using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

public class ShortcutLimitTests
{
    private static readonly DateTimeOffset _now = new(2026, 10, 19, 12, 0, 0, TimeSpan.Zero);

    private static readonly HashSet<Guid> _none = [];

    private static IReadOnlyList<Shortcut> Stored(params string[] packages) =>
        ShortcutCatalog.Merge([], [.. packages.Select(p => new IncomingApp(p, p))], _now).Added;

    private static HashSet<string> Reported(params string[] packages) => [.. packages];

    [Fact]
    public void WhatLeftTheTvGoesFirst_ThenTheEndOfTheOrder()
    {
        var stored = Stored("a.um", "b.dois", "c.tres", "d.quatro");

        ShortcutCatalog.Excess(stored, Reported("c.tres", "d.quatro"), _none, 1, long.MaxValue)
            .Select(s => s.Package).Should().Equal("b.dois", "a.um", "d.quatro");
    }

    [Fact]
    public void WhatThePersonChoseNeverGoes()
    {
        var stored = Stored("a.um", "b.dois", "c.tres");
        stored[0].SetCustomLabel("Cinema", _now);
        stored[1].SetEnabled(false, _now);

        ShortcutCatalog.Excess(stored, Reported(), new HashSet<Guid> { stored[2].Id }, 1, long.MaxValue).Should().BeEmpty();
    }

    [Fact]
    public void WithinTheLimits_NothingGoes() =>
        ShortcutCatalog.Excess(Stored("a.um", "b.dois"), Reported(), _none, 2, 0).Should().BeEmpty();
}
