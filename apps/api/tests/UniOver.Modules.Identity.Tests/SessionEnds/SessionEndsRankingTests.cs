using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.SessionEnds;

namespace UniOver.Modules.Identity.Tests.SessionEnds;

public sealed class SessionEndsRankingTests
{
    private static readonly DateOnly _today = new(2027, 1, 10);

    private static SessionEndCount Row(int daysAgo, string reason, long count, string browser = "safari", string platform = "iphone", string installed = "yes") =>
        new() { Day = _today.AddDays(-daysAgo), Reason = reason, Browser = browser, Platform = platform, Installed = installed, Count = count };

    [Fact]
    public void Rank_WithNothingCounted_IsEmpty() =>
        SessionEndsHandler.Rank([], 7, _today).Should().BeEquivalentTo(new SessionEndsPeriod(7, 0, [], 0, 0, 0));

    [Fact]
    public void Rank_CountsTodayAsTheFirstDay_AndLeavesTheEighthOut() =>
        SessionEndsHandler.Rank([Row(0, "expired", 1), Row(6, "expired", 2), Row(7, "expired", 4)], 7, _today).Total.Should().Be(3);

    [Fact]
    public void Rank_OrdersTiesByName_AndAddsTheDaysOfOneDeviceBeforeChoosingTheTop()
    {
        var ranked = SessionEndsHandler.Rank(
            [Row(0, "window", 5), Row(0, "expired", 2), Row(1, "expired", 3, "chrome", "pc", "no"), Row(2, "expired", 2, "safari")], 7, _today);

        ranked.Reasons.Select(r => r.Reason).Should().Equal("expired", "window");
        ranked.Reasons[0].Count.Should().Be(7);
        ranked.Reasons[0].Top.Should().Be(new SessionEndDevice("safari", "iphone", "yes", 4));
    }

    [Theory]
    [InlineData(29, false)]
    [InlineData(30, true)]
    [InlineData(3650, true)]
    [InlineData(3651, false)]
    public void Retention_CoversTheLongestPeriod(int days, bool valid) =>
        IdentityModuleOptions.IsValid(new IdentityModuleOptions { SessionEnds = { RetentionDays = days } }).Should().Be(valid);
}
