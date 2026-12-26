using System.Text;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Shopping.Domain;

/// <summary>
/// A chave do produto dentro do grupo: sem acento, sem diferença de caixa e sem espaço repetido, para que "Açúcar" e
/// "acucar " sejam o mesmo produto.
/// </summary>
public static class ProductNames
{
    public static string Normalize(string value)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(value);

        var builder = new StringBuilder(value.Length);
        var pendingSpace = false;
        foreach (var character in value)
        {
            if (PlainLetter.Of(character) is not { } letter)
            {
                continue;
            }

            if (char.IsWhiteSpace(letter))
            {
                pendingSpace = builder.Length > 0;
                continue;
            }

            if (pendingSpace)
            {
                builder.Append(' ');
                pendingSpace = false;
            }

            builder.Append(letter);
        }

        return builder.ToString();
    }
}
