using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

public class UsageRulesTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);
    private static readonly DateOnly Today = new(2026, 12, 16);
    private static readonly Guid By = new("11111111-1111-1111-1111-111111111111");
    private static readonly Guid RequestKey = new("22222222-2222-2222-2222-222222222222");
    private static readonly Guid Person = new("33333333-3333-3333-3333-333333333333");

    [Theory]
    [InlineData("module:tv", true)]
    [InlineData("module:pc", true)]
    [InlineData("module:TV", false)]
    [InlineData("module:tv ", false)]
    [InlineData("tv", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void CanLimit_OnlyTheExactModulesWithLimits(string? module, bool expected)
    {
        UsageRules.CanLimit(module).Should().Be(expected);
    }

    [Fact]
    public void ADay_HasAllItsMinutes()
    {
        UsageRules.DayMinutes.Should().Be(1440);
    }

    [Fact]
    public void Write_UsesTheShortNames_AndKeepsNoLimitApartFromNone()
    {
        DayUsageRule[] rules =
        [
            new(DayOfWeek.Sunday, null, []),
            new(DayOfWeek.Saturday, 0, [new(0, 1), new(60, UsageRules.DayMinutes)]),
        ];

        UsageRules.Write(rules).Should().Be("""[{"d":0,"m":null,"h":[]},{"d":6,"m":0,"h":[[0,1],[60,1440]]}]""");
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("null")]
    public void Read_WithoutDays_IsEmpty(string json)
    {
        UsageRules.Read(json).Should().BeEmpty();
    }

    [Theory]
    [InlineData("module:tv")]
    [InlineData("module:pc")]
    public void ALimit_KeepsWhoSetItAndTheWrittenDays(string module)
    {
        DayUsageRule[] days = [new(DayOfWeek.Monday, 30, [new(480, 720)])];

        var limit = UsageLimit.Create(Person, module, days, By, Now);

        (limit.UserId, limit.Module, limit.UpdatedBy, limit.UpdatedAt).Should().Be((Person, module, By, Now));
        limit.DaysJson.Should().Be(UsageRules.Write(days));
    }

    [Fact]
    public void ALimit_ForAModuleWithoutLimits_IsRefused()
    {
        var create = () => UsageLimit.Create(Person, "module:other", [], By, Now);

        create.Should().Throw<ArgumentException>().WithParameterName("module");
    }

    [Fact]
    public void TheIdOfAGift_StaysTheSameAcrossRetries()
    {
        // A fixed value: a retry that crosses a deployment must still find the line it left.
        UsageExtra.IdFor(By, RequestKey, Person, "module:tv", 20)
            .Should().Be(new Guid("e26bf921-4abe-bda3-f132-72ad6238888d"));
    }

    [Fact]
    public void TheIdOfAGift_ChangesWithEachOfItsParts()
    {
        var other = new Guid("44444444-4444-4444-4444-444444444444");
        Guid[] ids =
        [
            UsageExtra.IdFor(By, RequestKey, Person, "module:tv", 20),
            UsageExtra.IdFor(other, RequestKey, Person, "module:tv", 20),
            UsageExtra.IdFor(By, other, Person, "module:tv", 20),
            UsageExtra.IdFor(By, RequestKey, other, "module:tv", 20),
            UsageExtra.IdFor(By, RequestKey, Person, "module:pc", 20),
            UsageExtra.IdFor(By, RequestKey, Person, "module:tv", 21),
        ];

        ids.Should().OnlyHaveUniqueItems();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void AGift_WithoutMinutes_IsRefused(int minutes)
    {
        var create = () => UsageExtra.Create(Person, "module:tv", Today, minutes, By, Now);

        create.Should().Throw<ArgumentOutOfRangeException>().WithParameterName(nameof(minutes));
    }

    [Fact]
    public void AGift_OfOneMinute_KeepsWhatItWasGiven()
    {
        var id = UsageExtra.IdFor(By, RequestKey, Person, "module:tv", 1);

        var extra = UsageExtra.Create(Person, "module:tv", Today, 1, By, Now, id);

        (extra.Id, extra.UserId, extra.Module, extra.Day).Should().Be((id, Person, "module:tv", Today));
        (extra.Minutes, extra.GivenBy, extra.GivenAt).Should().Be((1, By, Now));
    }

    [Fact]
    public void AGift_WithoutARequestKey_GetsItsOwnId()
    {
        var first = UsageExtra.Create(Person, "module:tv", Today, 1, By, Now);
        var second = UsageExtra.Create(Person, "module:tv", Today, 1, By, Now);

        first.Id.Should().NotBeEmpty().And.NotBe(second.Id);
    }
}
