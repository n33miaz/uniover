using System.Collections.Frozen;
using System.Globalization;

namespace UniOver.BuildingBlocks.Persistence;

/// <summary>
/// A letra simples de um caractere, para as chaves de comparação que ficam gravadas. Feita à mão (e não com
/// <c>string.Normalize</c>) porque o Host roda com globalização invariante, onde <c>Normalize</c> devolve o texto como
/// veio; o conjunto cobre as letras do português e as dos nomes que os dados de origem trazem.
/// </summary>
public static class PlainLetter
{
    // Cada grupo diz de quais letras acentuadas sai a letra simples; fica em grupos para o par nunca desalinhar.
    private static readonly FrozenDictionary<char, char> _folding =
        new (char Plain, string Accented)[]
        {
            ('a', "àáâãäåāăą"), ('c', "çćč"), ('d', "ď"), ('e', "èéêëēėęě"), ('i', "ìíîïīį"), ('l', "ł"),
            ('n', "ñńň"), ('o', "òóôõöøōő"), ('r', "ŕř"), ('s', "śšş"), ('t', "ť"), ('u', "ùúûüūůűų"),
            ('y', "ýÿ"), ('z', "źżž"),
        }
        .SelectMany(group => group.Accented, (group, letter) => (letter, group.Plain))
        .ToFrozenDictionary(pair => pair.letter, pair => pair.Plain);

    /// <summary>Minúscula e sem acento; <c>null</c> para a marca que só acentua a letra anterior (nome decomposto).</summary>
    public static char? Of(char character)
    {
        if (CharUnicodeInfo.GetUnicodeCategory(character) == UnicodeCategory.NonSpacingMark)
        {
            return null;
        }

        var lower = char.ToLowerInvariant(character);
        return _folding.GetValueOrDefault(lower, lower);
    }
}
