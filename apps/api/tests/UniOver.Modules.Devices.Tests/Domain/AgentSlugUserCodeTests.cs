using AwesomeAssertions;
using UniOver.Modules.Devices.Domain;

namespace UniOver.Modules.Devices.Tests.Domain;

public sealed class AgentSlugUserCodeTests
{
    [Theory]
    [InlineData(null, AgentSlug.Fallback)]
    [InlineData("abc", "abc")]
    [InlineData("a b", "a-b")]
    public void Derive_HandlesAMissingNameAndTheShortestSlugs(string? name, string expected) =>
        AgentSlug.Derive(name).Should().Be(expected);

    [Fact]
    public void Derive_CutsAtFortyCharacters() =>
        AgentSlug.Derive(new string('a', 41)).Should().Be(new string('a', 40));

    [Fact]
    public void Derive_DropsTheHyphenLeftAtTheEndOfTheCut() =>
        AgentSlug.Derive(new string('a', 39) + " bbb").Should().Be(new string('a', 39));

    [Fact]
    public void IsValid_RejectsAMissingSlug() => AgentSlug.IsValid(null).Should().BeFalse();

    [Theory]
    [InlineData(40, true)]
    [InlineData(41, false)]
    public void IsValid_StopsAtFortyCharacters(int length, bool expected) =>
        AgentSlug.IsValid(new string('a', length)).Should().Be(expected);

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void WithSuffix_BelowTheFirstAttempt_KeepsTheSlug(int attempt) =>
        AgentSlug.WithSuffix("pc-casa", attempt).Should().Be("pc-casa");

    [Fact]
    public void WithSuffix_KeepsAHeadThatExactlyFits() =>
        AgentSlug.WithSuffix(new string('a', 38), 2).Should().Be(new string('a', 38) + "-2");

    [Fact]
    public void WithSuffix_DoesNotDoubleTheHyphenWhenTheCutEndsOnOne() =>
        AgentSlug.WithSuffix(new string('a', 37) + "-bb", 2).Should().Be(new string('a', 37) + "-2");

    [Fact]
    public void WithSuffix_RejectsAMissingSlug()
    {
        var act = () => AgentSlug.WithSuffix(null!, 2);

        act.Should().Throw<ArgumentNullException>();
    }

    [Theory]
    [InlineData("")]
    [InlineData("BCDFGHJ")]
    [InlineData("BCDFGHJKL")]
    public void Format_LeavesOtherLengthsUntouched(string code) => UserCode.Format(code).Should().Be(code);

    [Fact]
    public void Format_RejectsAMissingCode()
    {
        var act = () => UserCode.Format(null!);

        act.Should().Throw<ArgumentNullException>();
    }

    [Theory]
    [InlineData(32, "BCDFGHJK")]
    [InlineData(33, null)]
    public void Normalize_CapsTheTypedTextAtThirtyTwoCharacters(int length, string? expected) =>
        UserCode.Normalize("BCDFGHJK".PadRight(length)).Should().Be(expected);

    [Fact]
    public void Normalize_IgnoresRepeatedSeparators() =>
        UserCode.Normalize("-b c--d f-g h--j k-").Should().Be("BCDFGHJK");

    [Theory]
    [InlineData("BCDF\tGHJK")]
    [InlineData("BCDF_GHJK")]
    [InlineData("BCDF.GHJK")]
    public void Normalize_RejectsOtherSeparators(string input) => UserCode.Normalize(input).Should().BeNull();
}
