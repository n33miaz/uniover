using AwesomeAssertions;
using UniOver.Modules.Shopping.Domain;

namespace UniOver.Modules.Shopping.Tests.Domain;

public sealed class ProductNamesTests
{
    [Theory]
    [InlineData("  Açúcar   CRISTAL ", "acucar cristal")]
    [InlineData("Leite integral", "leite integral")]
    [InlineData("PÃO\tde\nFÔRMA", "pao de forma")]
    [InlineData("Arroz 5kg", "arroz 5kg")]
    public void Normalize_ProducesTheStableGroupKey(string input, string expected) =>
        ProductNames.Normalize(input).Should().Be(expected);

    [Fact]
    public void Normalize_GivesTheSameKey_ToNamesThatDifferOnlyByAccentCaseOrSpacing() =>
        ProductNames.Normalize("Feijão  Preto").Should().Be(ProductNames.Normalize(" feijao preto"));

    [Fact]
    public void Normalize_GivesTheSameKey_ToPrecomposedAndDecomposedAccents()
    {
        // Escaped so that an editor cannot silently turn one form into the other.
        const string precomposed = "Caf\u00E9 em Gr\u00E3o";
        const string decomposed = "Cafe\u0301 em Gra\u0303o";

        ProductNames.Normalize(decomposed).Should().Be("cafe em grao");
        ProductNames.Normalize(precomposed).Should().Be("cafe em grao");
    }

    [Theory]
    [InlineData("")]
    [InlineData("  ")]
    public void Normalize_RejectsAnEmptyName(string input) =>
        FluentActions.Invoking(() => ProductNames.Normalize(input)).Should().Throw<ArgumentException>();
}
