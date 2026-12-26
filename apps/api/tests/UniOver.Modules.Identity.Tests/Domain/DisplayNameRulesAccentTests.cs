using AwesomeAssertions;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Tests.Domain;

/// <summary>O acento que chega separado da letra (nome decomposto), sem ICU, como roda a produção.</summary>
public sealed class DisplayNameRulesAccentTests
{
    // Escapado para um editor não trocar uma forma pela outra.
    [Theory]
    [InlineData("\u0300", "aeiou", "\u00E0\u00E8\u00EC\u00F2\u00F9")] // àèìòù
    [InlineData("\u0301", "aceinorsuyz", "\u00E1\u0107\u00E9\u00ED\u0144\u00F3\u0155\u015B\u00FA\u00FD\u017A")] // áćéíńóŕśúýź
    [InlineData("\u0302", "aeiou", "\u00E2\u00EA\u00EE\u00F4\u00FB")] // âêîôû
    [InlineData("\u0303", "ano", "\u00E3\u00F1\u00F5")] // ãñõ
    [InlineData("\u0304", "aeiou", "\u0101\u0113\u012B\u014D\u016B")] // āēīōū
    [InlineData("\u0306", "a", "\u0103")] // ă
    [InlineData("\u0307", "ez", "\u0117\u017C")] // ėż
    [InlineData("\u0308", "aeiouy", "\u00E4\u00EB\u00EF\u00F6\u00FC\u00FF")] // äëïöüÿ
    [InlineData("\u030A", "au", "\u00E5\u016F")] // åů
    [InlineData("\u030B", "ou", "\u0151\u0171")] // őű
    [InlineData("\u030C", "cdenrstz", "\u010D\u010F\u011B\u0148\u0159\u0161\u0165\u017E")] // čďěňřšťž
    [InlineData("\u0327", "cs", "\u00E7\u015F")] // çş
    [InlineData("\u0328", "aeiu", "\u0105\u0119\u012F\u0173")] // ąęįų
    public void BothForms_GiveTheSameText_InBothCases(string mark, string plain, string composed)
    {
        foreach (var (letters, expected) in new[] { (plain, composed), (plain.ToUpperInvariant(), composed.ToUpperInvariant()) })
        {
            var decomposed = string.Concat(letters.Select(letter => letter + mark));

            DisplayNameRules.Normalize(decomposed).Value.Should().Be(expected);
            DisplayNameRules.Normalize(expected).Value.Should().Be(expected);
        }
    }

    [Theory]
    [InlineData("x\u0301")] // letra sem par
    [InlineData("o\u0338")] // o traço do ø não é acento
    [InlineData("a\u0323\u0301")] // só a marca colada na letra se junta
    [InlineData("\u0301a")] // marca antes da letra
    [InlineData("\U0001F600\u0301")]
    public void AMarkWithNoPair_StaysAsItCame(string text) => DisplayNameRules.Normalize(text).Value.Should().Be(text);

    [Fact]
    public void OnlyTheFirstMark_JoinsTheLetter() =>
        DisplayNameRules.Normalize("Jose\u0301\u0302").Value.Should().Be("Jos\u00E9\u0302");

    [Theory]
    [InlineData("Ana Maria 2")]
    [InlineData("\u0141ukasz S\u00F8ren")] // letras sem decomposição
    [InlineData("\u5C71\u7530 \U0001F600")]
    public void ATextWithoutMarks_ComesBackEqual(string text) => DisplayNameRules.Normalize(text).Value.Should().Be(text);
}
