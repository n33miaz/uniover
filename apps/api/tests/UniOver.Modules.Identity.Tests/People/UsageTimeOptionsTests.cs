using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.UsageTime;

namespace UniOver.Modules.Identity.Tests.People;

public class UsageTimeOptionsTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);

    [Fact]
    public void TheDefaults_AreValid_AndAZeroIsNot()
    {
        new UsageTimeOptions().IsValid().Should().BeTrue();
        new UsageTimeOptions { ActivityMinutes = 0 }.IsValid().Should().BeFalse();
        new UsageTimeOptions { CacheSeconds = 0 }.IsValid().Should().BeFalse();
        IdentityModuleOptions.IsValid(new IdentityModuleOptions { Usage = new UsageTimeOptions { WarnMinutes = 0 } }).Should().BeFalse();
    }

    [Fact]
    public void TheZone_IsTheOneOfTheAccount_ThenTheDefault_ThenTheFixedOffset()
    {
        var options = new UsageTimeOptions();
        options.ZoneOf("Asia/Tokyo").GetUtcOffset(Now).Should().Be(TimeSpan.FromHours(9));
        options.ZoneOf(null).GetUtcOffset(Now).Should().Be(TimeSpan.FromHours(-3));
        options.ZoneOf("Nowhere/Land").GetUtcOffset(Now).Should().Be(TimeSpan.FromHours(-3));

        // A server without time zone data still counts by the configured offset.
        new UsageTimeOptions { TimeZone = "Nowhere/Land", TimeZoneFallbackMinutes = -240 }.ZoneOf(null).GetUtcOffset(Now)
            .Should().Be(TimeSpan.FromHours(-4));
    }

    [Fact]
    public void HoursThatTouch_AreJoined_AndTheDayEndsAtTwentyFour()
    {
        var (limits, error) = UsageLimitRules.Parse(
            [new ModuleLimits("module:tv", [new UsageDayLimit("sunday", 30, [new("08:00", "12:00"), new("12:00", "14:30"), new("20:00", "24:00")])])], 4);

        error.Should().BeNull();
        limits!["module:tv"].Should().ContainSingle().Which.Should().BeEquivalentTo(
            new DayUsageRule(DayOfWeek.Sunday, 30, [new HourRange(480, 870), new HourRange(1200, 1440)]));
    }

    [Fact]
    public void MoreHoursThanTheOption_AreRefused() =>
        UsageLimitRules.Parse([new ModuleLimits("module:tv", [new UsageDayLimit("sunday", null, [new("08:00", "09:00"), new("10:00", "11:00")])])], 1)
            .Limits.Should().BeNull();

    [Fact]
    public void OnlyAnActiveGuest_BecomesAnAdministratorOfPeople_AndLosingTheAccessEndsIt()
    {
        var guest = User.CreateGuest("bia@exemplo.com", "Bia", "hash", Now);
        guest.IsPeopleManager.Should().BeFalse();
        guest.MakePeopleManager(Now);
        guest.IsPeopleManager.Should().BeTrue();
        guest.Disable(Now);
        guest.IsPeopleManager.Should().BeFalse();

        guest.Invoking(g => g.MakePeopleManager(Now)).Should().Throw<InvalidOperationException>();
        User.Create("dono@exemplo.com", "Dono", "hash", Now).Invoking(o => o.MakePeopleManager(Now)).Should().Throw<InvalidOperationException>();
    }
}
