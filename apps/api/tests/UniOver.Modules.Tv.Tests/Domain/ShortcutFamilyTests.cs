using AwesomeAssertions;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Tests.Domain;

public sealed class ShortcutFamilyTests
{
    [Fact]
    public void KeepsInstalledAppsAndRemovesOnlyForeignUninstalledPackages()
    {
        var now = DateTimeOffset.UtcNow;
        var samsung = Shortcut.Create("samsung.app.netflix", "Netflix", 1, now);
        var android = Shortcut.Create("com.netflix.mediaclient", "Netflix", 2, now);
        samsung.MarkGone(now);
        android.MarkGone(now);

        ShortcutFamily.IsForeignUninstalled(samsung, ["tv.kind.android"]).Should().BeTrue();
        ShortcutFamily.IsForeignUninstalled(android, ["tv.kind.samsung"]).Should().BeTrue();
        ShortcutFamily.IsForeignUninstalled(samsung, ["tv.kind.samsung"]).Should().BeFalse();
        ShortcutFamily.IsForeignUninstalled(android, ["tv.kind.android"]).Should().BeFalse();
        ShortcutFamily.IsForeignUninstalled(samsung, []).Should().BeFalse();
        ShortcutFamily.IsForeignUninstalled(Shortcut.Create("samsung.app.active", "Ativo", 3, now), ["tv.kind.android"]).Should().BeFalse();
    }

    [Fact]
    public void TreatsRokuAsItsOwnFamily()
    {
        var now = DateTimeOffset.UtcNow;
        var roku = Shortcut.Create("roku.app.id12", "Netflix", 1, now);
        var samsung = Shortcut.Create("samsung.app.netflix", "Netflix", 2, now);
        var android = Shortcut.Create("com.netflix.mediaclient", "Netflix", 3, now);
        roku.MarkGone(now);
        samsung.MarkGone(now);
        android.MarkGone(now);

        ShortcutFamily.IsForeignUninstalled(roku, ["tv.kind.roku"]).Should().BeFalse();
        ShortcutFamily.IsForeignUninstalled(samsung, ["tv.kind.roku"]).Should().BeTrue();
        ShortcutFamily.IsForeignUninstalled(android, ["tv.kind.roku"]).Should().BeTrue();
        ShortcutFamily.IsForeignUninstalled(roku, ["tv.kind.android"]).Should().BeTrue();
        ShortcutFamily.IsForeignUninstalled(roku, ["tv.kind.samsung"]).Should().BeTrue();
        ShortcutFamily.IsForeignUninstalled(roku, ["tv.kind.roku", "tv.kind.android"]).Should().BeFalse();
    }

    [Theory]
    [InlineData(new[] { "tv.remote", "tv.kind.roku" }, "roku")]
    [InlineData(new[] { "tv.kind.samsung" }, "samsung")]
    [InlineData(new[] { "tv.kind.android", "tv.adb" }, "android")]
    [InlineData(new[] { "tv.remote" }, null)]
    public void ReadsTheDeclaredKind(string[] capabilities, string? kind)
    {
        ShortcutFamily.KindOf(capabilities).Should().Be(kind);
        ShortcutFamily.KindOfPackage("roku.app.id837").Should().Be("roku");
    }

    [Theory]
    [InlineData("org.tizen.browser")]
    [InlineData("Ab3dEf6hIj.VideoApp")]
    public void ATizenIdWithADot_IsOfASamsung(string package)
    {
        var app = Shortcut.Create(package, "App", 1, DateTimeOffset.UnixEpoch);
        app.MarkGone(DateTimeOffset.UnixEpoch);

        ShortcutFamily.IsForeignUninstalled(app, ["tv.kind.samsung"]).Should().BeFalse("its row, with the place and the name, waits for it");
        ShortcutFamily.IsForeignUninstalled(app, ["tv.kind.android"]).Should().BeTrue();
    }

    [Theory]
    [InlineData("com.example.video")]
    [InlineData("com.example")]
    [InlineData("abcdefghij.android.app")]
    public void AnAndroidPackage_IsStillOfAnotherKindForASamsung(string package) =>
        ShortcutFamily.KindOfPackage(package).Should().Be("android");
}
