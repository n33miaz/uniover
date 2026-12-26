using AwesomeAssertions;
using UniOver.Modules.Training.Domain;

namespace UniOver.Modules.Training.Tests.Domain;

public sealed class TextNormalizerFoldingTests
{
    // Escapado para um editor não trocar uma forma pela outra.
    [Theory]
    [InlineData("Eleva\u00E7\u00E3o p\u00E9lvica")]
    [InlineData("Elevac\u0327a\u0303o pe\u0301lvica")]
    public void BothForms_GiveTheSameKeyAndSlug(string name)
    {
        TextNormalizer.Fold(name).Should().Be("elevacao pelvica");
        TextNormalizer.Slugify(name).Should().Be("elevacao-pelvica");
    }

    /// <summary>Os slugs estão gravados: a letra de cada acento coberto não pode mudar.</summary>
    [Fact]
    public void EveryCoveredLetter_KeepsItsPlainLetter() =>
        TextNormalizer.Fold("àáâãäåāăą çćč ď èéêëēėęě ìíîïīį ł ñńň òóôõöøōő ŕř śšş ť ùúûüūůűų ýÿ źżž")
            .Should().Be("aaaaaaaaa ccc d eeeeeeee iiiiii l nnn oooooooo rr sss t uuuuuuuu yy zzz");
}
