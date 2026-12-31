using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using NSec.Cryptography;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>
/// The bytes the key signs for the Windows sign-in screen (ADR 0046): the layout of the lock screen proof with another domain, so
/// neither is worth in the place of the other. Both sides are tested against
/// <c>contracts/agent/secure-desktop/vectors/prelogon-proof.v1.json</c>.
/// </summary>
internal static class PrelogonProof
{
    private static ReadOnlySpan<byte> Domain => "uniover-prelogon-proof-v1\0"u8;

    public static byte[] Message(string device, uint session, ReadOnlySpan<byte> code, int seconds)
    {
        // The domain of the lock screen ends at the first zero byte; everything after it is the same in the two proofs.
        var lockScreen = UnlockProof.Message(device, session, code, seconds).AsSpan();
        return [.. Domain, .. lockScreen[(lockScreen.IndexOf((byte)0) + 1)..]];
    }
}

/// <summary>
/// The keys of the approval (<see cref="UnlockSigningKeys"/>) used in the domain of the sign-in screen, and the only answer to "does
/// this mode exist in this API?": with the option on and a valid key. Read once: changing the configuration asks for a restart.
/// </summary>
internal sealed partial class PrelogonSigner : IDisposable
{
    private readonly UnlockSigningKeys _keys;
    private readonly Dictionary<string, Key> _byId = new(StringComparer.Ordinal);

    public PrelogonSigner(UnlockSigningKeys keys, IOptions<DevicesModuleOptions> options, ILogger<PrelogonSigner> logger)
    {
        ArgumentNullException.ThrowIfNull(keys);
        ArgumentNullException.ThrowIfNull(options);
        _keys = keys;
        if (!options.Value.PrelogonAccess.Enabled)
        {
            return;
        }

        if (!keys.Available)
        {
            LogWithoutKey(logger);
            return;
        }

        var approval = options.Value.UnlockApproval;
        foreach (var seed in new[] { approval.SigningKey, approval.PreviousSigningKey })
        {
            // The parser of the approval decides what a valid key is; its key only signs in the domain of the lock screen.
            using var known = UnlockSigningKey.Parse(seed);
            if (known is not null && !_byId.ContainsKey(known.KeyId))
            {
                _byId[known.KeyId] = Key.Import(
                    SignatureAlgorithm.Ed25519, Convert.FromBase64String(seed.Trim()), KeyBlobFormat.RawPrivateKey);
            }
        }
    }

    public bool Available => _byId.Count > 0;

    /// <summary>Whether the PC pinned a key this API can sign with.</summary>
    public bool Knows(IReadOnlyCollection<string> keyIds) => Available && _keys.For(keyIds) is not null;

    /// <summary>The proof for that PC, or null when it accepts none of the keys.</summary>
    public byte[]? Prove(string device, PrelogonChallenge challenge, int seconds)
    {
        ArgumentNullException.ThrowIfNull(challenge);
        if (!Available || _keys.For(challenge.KeyIds) is not { } chosen)
        {
            return null;
        }

        var message = PrelogonProof.Message(device, challenge.WindowsSession, challenge.Code, seconds);
        return UnlockProof.Encode(challenge.Code, seconds, SignatureAlgorithm.Ed25519.Sign(_byId[chosen.KeyId], message));
    }

    public void Dispose()
    {
        foreach (var key in _byId.Values)
        {
            key.Dispose();
        }
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "Modules:Devices:PrelogonAccess is on, but UnlockApproval is off or has no valid key; the access before the first sign-in stays off.")]
    private static partial void LogWithoutKey(ILogger logger);
}
