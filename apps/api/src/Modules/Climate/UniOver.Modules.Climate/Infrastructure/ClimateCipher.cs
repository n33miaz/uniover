using System.Security.Cryptography;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// AES-GCM de um segredo do módulo, vinculado a quem ele pertence: a cifra de uma pessoa não abre na linha de outra. O mesmo formato do
/// segredo do autenticador no Identity: versão, nonce, etiqueta e texto cifrado.
/// </summary>
internal static class ClimateCipher
{
    public const int KeyLength = 32;

    private const byte Version = 1;
    private const int NonceLength = 12;
    private const int TagLength = 16;
    private const int HeaderLength = 1 + NonceLength + TagLength;

    public static byte[] Seal(byte[] key, ReadOnlySpan<byte> boundTo, ReadOnlySpan<byte> plain)
    {
        var result = new byte[HeaderLength + plain.Length];
        result[0] = Version;
        var nonce = result.AsSpan(1, NonceLength);
        RandomNumberGenerator.Fill(nonce);
        using var aes = new AesGcm(key, TagLength);
        aes.Encrypt(nonce, plain, result.AsSpan(HeaderLength), result.AsSpan(1 + NonceLength, TagLength), boundTo);
        return result;
    }

    /// <summary>O texto, ou nulo quando a chave é outra ou a cifra foi alterada.</summary>
    public static byte[]? Open(byte[] key, ReadOnlySpan<byte> boundTo, ReadOnlySpan<byte> encrypted)
    {
        if (encrypted.Length <= HeaderLength || encrypted[0] != Version)
        {
            return null;
        }

        var plain = new byte[encrypted.Length - HeaderLength];
        using var aes = new AesGcm(key, TagLength);
        try
        {
            aes.Decrypt(encrypted.Slice(1, NonceLength), encrypted[HeaderLength..], encrypted.Slice(1 + NonceLength, TagLength), plain, boundTo);
        }
        catch (CryptographicException)
        {
            return null;
        }

        return plain;
    }
}
