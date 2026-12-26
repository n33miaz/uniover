using AwesomeAssertions;
using UniOver.Modules.Shopping.Domain;

namespace UniOver.Modules.Shopping.Tests.Domain;

/// <summary>A chave do produto sem ICU, como na produção: o acento sai igual, venha composto ou decomposto.</summary>
public sealed class ProductKeyFoldingTests
{
    [Fact]
    public void TheTests_RunWithoutIcu_LikeTheHost() =>
        (AppContext.TryGetSwitch("System.Globalization.Invariant", out var invariant) && invariant).Should().BeTrue();

    // Escapado para um editor não trocar uma forma pela outra.
    [Theory]
    [InlineData("A\u00E7\u00FAcar", "acucar")]
    [InlineData("Ac\u0327u\u0301car", "acucar")]
    [InlineData("P\u00C3O DE L\u00D3", "pao de lo")]
    [InlineData("PA\u0303O DE LO\u0301", "pao de lo")]
    public void Normalize_DropsTheAccent_InBothForms(string name, string expected) =>
        ProductNames.Normalize(name).Should().Be(expected);

    [Theory]
    [InlineData("\u00C1gua com g\u00E1s", "bebidas")]
    [InlineData("A\u0301gua com ga\u0301s", "bebidas")]
    [InlineData("Agua com gas", "bebidas")]
    public void Categorize_FindsTheCategory_WithOrWithoutTheAccent(string name, string expected) =>
        ShoppingCategories.Categorize(name).Should().Be(expected);
}
