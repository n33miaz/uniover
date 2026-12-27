using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// Cifra o token do fabricante com AES-GCM e a chave própria do módulo, vinculado à conta: a cifra de uma pessoa não abre na
/// linha de outra. O mesmo formato do segredo do autenticador no Identity: versão, nonce, etiqueta e texto cifrado.
/// </summary>
internal sealed class ClimateTokenProtector(IOptions<ClimateModuleOptions> options)
{
    private const byte Version = 1;
    private const int NonceLength = 12;
    private const int TagLength = 16;
    private const int HeaderLength = 1 + NonceLength + TagLength;

    private readonly byte[]? _key = options.Value.TryTokenKey();

    /// <summary>Sem a chave na configuração nenhum token é aceito.</summary>
    public bool Available => _key is not null;

    public byte[] Protect(Guid userId, string token)
    {
        var plain = Encoding.UTF8.GetBytes(token);
        var result = new byte[HeaderLength + plain.Length];
        result[0] = Version;
        var nonce = result.AsSpan(1, NonceLength);
        RandomNumberGenerator.Fill(nonce);
        using var aes = new AesGcm(_key ?? throw new InvalidOperationException("Modules:Climate:TokenKey ausente."), TagLength);
        aes.Encrypt(nonce, plain, result.AsSpan(HeaderLength), result.AsSpan(1 + NonceLength, TagLength), userId.ToByteArray());
        return result;
    }

    /// <summary>O token, ou nulo quando a chave falta ou mudou, ou quando a linha foi alterada: a pessoa conecta de novo.</summary>
    public string? Unprotect(Guid userId, byte[] encrypted)
    {
        if (_key is null || encrypted.Length <= HeaderLength || encrypted[0] != Version)
        {
            return null;
        }

        var plain = new byte[encrypted.Length - HeaderLength];
        using var aes = new AesGcm(_key, TagLength);
        try
        {
            aes.Decrypt(
                encrypted.AsSpan(1, NonceLength), encrypted.AsSpan(HeaderLength), encrypted.AsSpan(1 + NonceLength, TagLength), plain, userId.ToByteArray());
        }
        catch (CryptographicException)
        {
            return null;
        }

        return Encoding.UTF8.GetString(plain);
    }
}
