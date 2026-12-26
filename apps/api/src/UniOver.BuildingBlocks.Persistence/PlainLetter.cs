using System.Collections.Frozen;
using System.Globalization;
using System.Text;

namespace UniOver.BuildingBlocks.Persistence;

/// <summary>
/// A letra simples de um caractere, para as chaves de comparação que ficam gravadas, e a letra acentuada num caractere
/// só, para os nomes. Feitas à mão (e não com <c>string.Normalize</c>) porque o Host roda com globalização invariante,
/// onde <c>Normalize</c> devolve o texto como veio; o conjunto cobre as letras do português e as dos nomes que os dados
/// de origem trazem.
/// </summary>
public static class PlainLetter
{
    // Por marca de acento, cada letra simples seguida da acentuada; ficam lado a lado para o par nunca desalinhar.
    private static readonly (char? Mark, char Plain, char Accented)[] _letters =
        [.. new (char? Mark, string Pairs)[]
        {
            ('\u0300', "aàeèiìoòuù"),
            ('\u0301', "aácćeéiínńoórŕsśuúyýzź"),
            ('\u0302', "aâeêiîoôuû"),
            ('\u0303', "aãnñoõ"),
            ('\u0304', "aāeēiīoōuū"),
            ('\u0306', "aă"),
            ('\u0307', "eėzż"),
            ('\u0308', "aäeëiïoöuüyÿ"),
            ('\u030A', "aåuů"),
            ('\u030B', "oőuű"),
            ('\u030C', "cčdďeěnňrřsštťzž"),
            ('\u0327', "cçsş"),
            ('\u0328', "aąeęiįuų"),
            (null, "lłoø"), // o traço faz parte da letra: não existe marca que a forme
        }
        .SelectMany(group => group.Pairs.Chunk(2), (group, pair) => (group.Mark, pair[0], pair[1]))];

    private static readonly FrozenDictionary<char, char> _folding =
        _letters.ToFrozenDictionary(letter => letter.Accented, letter => letter.Plain);

    private static readonly FrozenDictionary<(char Letter, char Mark), char> _composed = _letters
        .Where(letter => letter.Mark is not null)
        .SelectMany(letter => new[]
        {
            (Key: (letter.Plain, letter.Mark!.Value), letter.Accented),
            (Key: (char.ToUpperInvariant(letter.Plain), letter.Mark!.Value), Accented: char.ToUpperInvariant(letter.Accented)),
        })
        .ToFrozenDictionary(pair => pair.Key, pair => pair.Accented);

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

    /// <summary>
    /// Junta num caractere só a letra coberta e a marca logo depois dela (nome decomposto). O resto fica como veio, na
    /// mesma ordem: a marca sem par e, quando a letra traz várias, as que vêm depois da primeira.
    /// </summary>
    public static string Compose(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        if (!text.AsSpan().ContainsAnyInRange('\u0300', '\u036F'))
        {
            return text;
        }

        var composed = new StringBuilder(text.Length);
        foreach (var character in text)
        {
            if (composed.Length > 0 && _composed.TryGetValue((composed[^1], character), out var letter))
            {
                composed[^1] = letter;
            }
            else
            {
                composed.Append(character);
            }
        }

        return composed.ToString();
    }
}
