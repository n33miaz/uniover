using System.Security.Cryptography;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NSec.Cryptography;

namespace UniOver.Modules.Devices.Features.UnlockApproval;

/// <summary>Uma chave Ed25519 de assinatura das provas. Não é um <c>record</c>: nada dela pode sair num <c>ToString</c>.</summary>
internal sealed class UnlockSigningKey : IDisposable
{
    private const int KeyIdLength = 16;

    private readonly Key _key;

    private UnlockSigningKey(Key key)
    {
        _key = key;
        KeyId = IdOf(key.PublicKey.Export(KeyBlobFormat.RawPublicKey));
    }

    /// <summary>Como o PC nomeia a chave que fixou: o começo do SHA-256 da chave pública crua, em hexadecimal.</summary>
    public string KeyId { get; }

    public static string IdOf(ReadOnlySpan<byte> publicKey) =>
        Convert.ToHexStringLower(SHA256.HashData(publicKey))[..KeyIdLength];

    /// <summary>A chave da configuração (semente de 32 bytes em base64), ou nulo se falta ou está fora do formato.</summary>
    public static UnlockSigningKey? Parse(string? base64)
    {
        Span<byte> seed = stackalloc byte[SignatureAlgorithm.Ed25519.PrivateKeySize];
        try
        {
            return !string.IsNullOrWhiteSpace(base64)
                && Convert.TryFromBase64String(base64.Trim(), seed, out var written)
                && written == seed.Length
                    ? new UnlockSigningKey(Key.Import(SignatureAlgorithm.Ed25519, seed, KeyBlobFormat.RawPrivateKey))
                    : null;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(seed);
        }
    }

    public byte[] Prove(string device, uint session, ReadOnlySpan<byte> code, int seconds) =>
        UnlockProof.Encode(
            code, seconds, SignatureAlgorithm.Ed25519.Sign(_key, UnlockProof.Message(device, session, code, seconds)));

    public void Dispose() => _key.Dispose();
}

/// <summary>
/// As chaves da aprovação e a única resposta para "a aprovação existe nesta API?": só com a opção ligada e a chave atual
/// válida. A rota, a lista de <c>features</c> e o tratador perguntam aqui. Lida uma vez: mudar a configuração pede reiniciar.
/// </summary>
internal sealed partial class UnlockSigningKeys : IDisposable
{
    private readonly UnlockSigningKey? _current;
    private readonly UnlockSigningKey? _previous;

    public UnlockSigningKeys(IOptions<DevicesModuleOptions> options, ILogger<UnlockSigningKeys> logger)
    {
        ArgumentNullException.ThrowIfNull(options);
        var settings = options.Value.UnlockApproval;
        if (!settings.Enabled)
        {
            return;
        }

        _current = UnlockSigningKey.Parse(settings.SigningKey);
        _previous = UnlockSigningKey.Parse(settings.PreviousSigningKey);
        if (_current is null)
        {
            LogCurrentKeyInvalid(logger);
        }

        if (_previous is null && !string.IsNullOrWhiteSpace(settings.PreviousSigningKey))
        {
            LogPreviousKeyInvalid(logger);
        }
    }

    public bool Available => _current is not null;

    /// <summary>A chave atual se o PC a fixou; senão a anterior, durante uma troca; nulo se ele não aceita nenhuma.</summary>
    public UnlockSigningKey? For(IReadOnlyCollection<string> keyIds) =>
        !Available ? null
        : keyIds.Contains(_current!.KeyId, StringComparer.Ordinal) ? _current
        : _previous is not null && keyIds.Contains(_previous.KeyId, StringComparer.Ordinal) ? _previous
        : null;

    public void Dispose()
    {
        _current?.Dispose();
        _previous?.Dispose();
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Modules:Devices:UnlockApproval:SigningKey falta ou está fora do formato; a aprovação de desbloqueio fica desligada.")]
    private static partial void LogCurrentKeyInvalid(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "Modules:Devices:UnlockApproval:PreviousSigningKey está fora do formato e foi ignorada.")]
    private static partial void LogPreviousKeyInvalid(ILogger logger);
}
