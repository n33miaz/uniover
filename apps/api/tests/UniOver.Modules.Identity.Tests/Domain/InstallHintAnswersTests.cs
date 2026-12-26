using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

public class InstallHintAnswersTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 16, 18, 0, 0, TimeSpan.Zero);
    private static readonly long Ceiling = (Now + InstallHintRules.MaxClockSkew).ToUnixTimeMilliseconds();
    private static readonly InstallHintScope Answer = new(1, null);

    private static Dictionary<string, InstallHintScope?> One(string scope, InstallHintScope? value) => new() { [scope] = value };

    private static Dictionary<string, InstallHintScope?> Many(int count) =>
        Enumerable.Range(0, count).ToDictionary(i => $"app{i}", _ => (InstallHintScope?)Answer);

    private static InstallHintScope MergeOne(InstallHintScope? current, InstallHintScope incoming) =>
        InstallHintRules.Merge(
            current is null ? null : new Dictionary<string, InstallHintScope> { ["tv"] = current }, One("tv", incoming), Now)["tv"];

    [Fact]
    public void Validate_WithoutABody_IsRefused()
    {
        InstallHintRules.Validate(null).Should().NotBeNull();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(InstallHintRules.MaxScopes)]
    public void Validate_UpToTheLimitOfApps_IsAccepted(int count)
    {
        InstallHintRules.Validate(Many(count)).Should().BeNull();
    }

    [Fact]
    public void Validate_OneAppAboveTheLimit_IsRefused()
    {
        InstallHintRules.Validate(Many(InstallHintRules.MaxScopes + 1)).Should().NotBeNull();
    }

    [Theory]
    [InlineData("a")]
    [InlineData("7")]
    [InlineData("tv")]
    [InlineData("a-")]
    [InlineData("abcdefghij-abcdefghij-abcdefghij-abcdefg")]
    public void Validate_AShortLowercaseId_IsAccepted(string scope)
    {
        InstallHintRules.Validate(One(scope, Answer)).Should().BeNull();
    }

    [Theory]
    [InlineData("")]
    [InlineData("-tv")]
    [InlineData("Tv")]
    [InlineData("t v")]
    [InlineData("tv_1")]
    [InlineData("tv\n")]
    [InlineData("água")]
    [InlineData("abcdefghij-abcdefghij-abcdefghij-abcdefgh")]
    public void Validate_AnyOtherId_IsRefused(string scope)
    {
        InstallHintRules.Validate(One(scope, Answer)).Should().NotBeNull();
    }

    [Fact]
    public void Validate_AnAppWithoutAnAnswer_IsRefused()
    {
        InstallHintRules.Validate(One("tv", null)).Should().NotBeNull();
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData(0L, true)]
    [InlineData(long.MaxValue, true)]
    [InlineData(-1L, false)]
    public void Validate_OnlyANegativeInstant_IsRefused(long? dismissedAt, bool accepted)
    {
        (InstallHintRules.Validate(One("tv", new(dismissedAt, null))) is null).Should().Be(accepted);
    }

    [Theory]
    [InlineData(-1, -1)]
    [InlineData(0, 0)]
    [InlineData(1, 0)]
    public void Merge_AnInstantAheadOfTheClock_StopsAtTheAllowedSkew(long sent, long kept)
    {
        MergeOne(null, new(Ceiling + sent, null)).DismissedAt.Should().Be(Ceiling + kept);
    }

    [Theory]
    [InlineData(null, null, null)]
    [InlineData(5L, null, 5L)]
    [InlineData(null, 5L, 5L)]
    [InlineData(5L, 9L, 9L)]
    [InlineData(9L, 5L, 9L)]
    public void Merge_KeepsTheNewestInstant(long? stored, long? sent, long? kept)
    {
        MergeOne(new(stored, null), new(sent, null)).DismissedAt.Should().Be(kept);
    }

    [Theory]
    [InlineData(null, null, null)]
    [InlineData(null, false, null)]
    [InlineData(false, false, null)]
    [InlineData(null, true, true)]
    [InlineData(true, null, true)]
    [InlineData(true, false, true)]
    public void Merge_NeverIsKeptOnlyWhenTrue(bool? stored, bool? sent, bool? kept)
    {
        MergeOne(new(null, stored), new(null, sent)).Never.Should().Be(kept);
    }

    [Fact]
    public void Merge_KeepsTheOtherApps_SkipsAMissingAnswer_AndLeavesTheInputAlone()
    {
        var current = new Dictionary<string, InstallHintScope> { ["tv"] = new(5, null), ["treino"] = new(null, true) };
        var incoming = new Dictionary<string, InstallHintScope?> { ["tv"] = new(9, null), ["treino"] = null, ["pc"] = null };

        var merged = InstallHintRules.Merge(current, incoming, Now);

        merged.Should().BeEquivalentTo(
            new Dictionary<string, InstallHintScope> { ["tv"] = new(9, null), ["treino"] = new(null, true) });
        current["tv"].Should().Be(new InstallHintScope(5, null));
    }

    [Fact]
    public void Answers_AreCreated_AndReplaced_WithTheirInstant()
    {
        var userId = new Guid("11111111-1111-1111-1111-111111111111");
        var answers = InstallHintAnswers.Create(userId, """{"tv":{}}""", Now);
        (answers.UserId, answers.AnswersJson, answers.UpdatedAt).Should().Be((userId, """{"tv":{}}""", Now));

        answers.Replace("{}", Now.AddMinutes(1));

        (answers.UserId, answers.AnswersJson, answers.UpdatedAt).Should().Be((userId, "{}", Now.AddMinutes(1)));
    }
}
