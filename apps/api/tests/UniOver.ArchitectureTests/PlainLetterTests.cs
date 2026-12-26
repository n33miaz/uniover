using AwesomeAssertions;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.ArchitectureTests;

public sealed class PlainLetterTests
{
    [Theory]
    [InlineData('A', 'a')]
    [InlineData('Z', 'z')]
    [InlineData('\u00C7', 'c')] // Ç
    [InlineData('\u00C3', 'a')] // Ã
    [InlineData('\u0141', 'l')] // Ł
    [InlineData('\u00D8', 'o')] // Ø
    public void Of_GivesTheLowercasePlainLetter_ForUppercase(char character, char expected) =>
        PlainLetter.Of(character).Should().Be(expected);

    [Theory]
    [InlineData('7', '7')]
    [InlineData(' ', ' ')]
    [InlineData('-', '-')]
    [InlineData('\u00DF', '\u00DF')] // ß
    [InlineData('\u0110', '\u0111')] // Đ only changes case: it is not a covered letter
    [InlineData('\u00B4', '\u00B4')] // spacing acute accent
    [InlineData('\uD83D', '\uD83D')] // half of a surrogate pair
    public void Of_KeepsACharacterOutsideTheCoveredLetters(char character, char expected) =>
        PlainLetter.Of(character).Should().Be(expected);

    [Theory]
    [InlineData('\u0300')]
    [InlineData('\u0327')]
    [InlineData('\u0338')]
    [InlineData('\u036F')]
    public void Of_GivesNull_ForANonSpacingMark(char mark) => PlainLetter.Of(mark).Should().BeNull();

    [Fact]
    public void Compose_RefusesNull()
    {
        var compose = () => PlainLetter.Compose(null!);

        compose.Should().Throw<ArgumentNullException>().WithParameterName("text");
    }

    [Theory]
    [InlineData("", "")]
    [InlineData("\u0301", "\u0301")] // a mark alone
    [InlineData("\u00E9\u0301", "\u00E9\u0301")] // the letter is already accented
    [InlineData("l\u0301", "l\u0301")] // the pair is not covered
    [InlineData("a\u036F", "a\u036F")] // last mark of the range, with no pair
    [InlineData("Ac\u0327u\u0301car", "A\u00E7\u00FAcar")]
    public void Compose_JoinsOnlyCoveredPairs(string text, string expected) =>
        PlainLetter.Compose(text).Should().Be(expected);
}
