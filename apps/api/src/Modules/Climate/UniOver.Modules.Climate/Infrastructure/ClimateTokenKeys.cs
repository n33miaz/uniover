using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Climate.Persistence;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>The generated key, open, with the text of the row it came from: when the row is another, so may be the key.</summary>
internal sealed class GeneratedKey(byte[] wrapped, byte[] key)
{
    public byte[] Wrapped { get; } = wrapped;

    public byte[] Key { get; } = key;
}

/// <summary>What the process remembers of the keys: the generated one, once it was opened, and what was already said in the log.</summary>
internal sealed class ClimateKeyMemory
{
    private readonly ConcurrentDictionary<object, bool> _said = new();

    /// <summary>The generated key, by the row it came from. A failure is never kept: the next use reads the row again.</summary>
    public GeneratedKey? Generated { get; set; }

    /// <summary>Whether the row already says which configured key was used.</summary>
    public bool CheckRecorded { get; set; }

    public bool FirstTime(object notice) => _said.TryAdd(notice, true);

    public void Solved(object notice) => _said.TryRemove(notice, out _);
}

/// <summary>
/// The key that protects the tokens. The one of the configuration wins; without it the server draws one on the first use and keeps it in
/// one row of the schema, encrypted under the signing key of the sessions. Nothing here deletes a token or a key that does not open: the
/// remedy is in the log, and the right key reads everything again.
/// </summary>
internal sealed partial class ClimateTokenKeys(
    ClimateDbContext db,
    JwtKeySet signing,
    IOptions<ClimateModuleOptions> options,
    ClimateKeyMemory memory,
    TimeProvider time,
    ILogger<ClimateTokenKeys> logger)
{
    /// <summary>Reading again after another instance won: twice is enough, and the rest is margin.</summary>
    private const int MaxRounds = 4;

    private static readonly byte[] WrappingLabel = "uniover/climate/token-key/v1"u8.ToArray();
    private static readonly byte[] CheckLabel = "uniover/climate/configured-key-check/v1"u8.ToArray();

    private readonly byte[]? _configured = options.Value.TryTokenKey();

    private enum Notice
    {
        Ephemeral,
        Unreadable,
        ConfiguredMissing,
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "A chave dos tokens do ar-condicionado não pode ser usada com uma chave de assinatura temporária. Defina Modules:Identity:Jwt:SigningKey; nada foi apagado.")]
    private static partial void LogEphemeral(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "A chave dos tokens do ar-condicionado não abre com as chaves de assinatura atuais (ela foi fechada com a de kid {KeyId}). Defina Modules:Identity:Jwt:PreviousSigningKey com a chave que estava em uso. Só se ela se perdeu de vez, ligue Modules:Climate:ReplaceUnreadableKey: cada pessoa conecta de novo. Nada foi apagado.")]
    private static partial void LogUnreadable(ILogger logger, string? keyId);

    [LoggerMessage(Level = LogLevel.Error, Message = "Há tokens do ar-condicionado gravados com uma chave da configuração que não está mais lá. Devolva o valor de Modules:Climate:TokenKey; nada foi apagado.")]
    private static partial void LogConfiguredMissing(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "Um token do ar-condicionado não abre com nenhuma chave disponível e foi mantido. Devolva o valor de Modules:Climate:TokenKey com que ele foi gravado, ou a pessoa conecta de novo.")]
    private static partial void LogTokenOfAnotherConfigured(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "Um token do ar-condicionado não abre com nenhuma chave disponível e foi mantido. A chave com que ele foi gravado não está mais aqui: a pessoa conecta de novo.")]
    private static partial void LogTokenUnreadable(ILogger logger);

    [LoggerMessage(Level = LogLevel.Warning, Message = "A chave dos tokens do ar-condicionado foi trocada por uma nova, por causa de Modules:Climate:ReplaceUnreadableKey. Quem já tinha conectado conecta de novo; desligue a opção agora.")]
    private static partial void LogReplaced(ILogger logger);

    /// <summary>The key for a new token, drawn now if there is none; null when none can be used. It always looks at the row.</summary>
    public async Task<byte[]?> ForWritingAsync(CancellationToken cancellationToken)
    {
        if (_configured is null)
        {
            return await GeneratedAsync(writing: true, cancellationToken);
        }

        await RecordCheckAsync(_configured, cancellationToken);
        return _configured;
    }

    public static byte[] Protect(byte[] key, Guid userId, string token) =>
        ClimateCipher.Seal(key, userId.ToByteArray(), Encoding.UTF8.GetBytes(token));

    /// <summary>The token, or null when no available key opens it. It stays where it is: it was not the maker who refused it.</summary>
    public async Task<string?> OpenAsync(ClimateConnection connection, CancellationToken cancellationToken)
    {
        if (_configured is not null && Open(_configured, connection) is { } token)
        {
            if (!memory.CheckRecorded)
            {
                await RecordCheckAsync(_configured, cancellationToken);
            }

            return token;
        }

        // The key in memory first; when it does not open the token, another instance may have changed the row.
        token = memory.Generated is { } known ? Open(known.Key, connection) : null;
        if (token is null)
        {
            if (await GeneratedAsync(writing: false, cancellationToken) is { } generated)
            {
                token = Open(generated, connection);
            }
            else if (_configured is null || (await RowAsync(cancellationToken))?.WrappedKey is not null)
            {
                // The reason is already in the log, and it is not about this token.
                return null;
            }
        }

        if (token is null)
        {
            await TellUnreadableAsync(connection, cancellationToken);
        }
        else if (_configured is not null)
        {
            await RewriteAsync(connection, token, _configured, cancellationToken);
        }

        return token;
    }

    private static string? Open(byte[] key, ClimateConnection connection) =>
        ClimateCipher.Open(key, connection.UserId.ToByteArray(), connection.Token) is { } plain ? Encoding.UTF8.GetString(plain) : null;

    private Task<ClimateTokenKey?> RowAsync(CancellationToken cancellationToken) =>
        db.TokenKeys.AsNoTracking().SingleOrDefaultAsync(cancellationToken);

    /// <summary>The generated key; null when there is none to use, with the reason in the log.</summary>
    private async Task<byte[]?> GeneratedAsync(bool writing, CancellationToken cancellationToken)
    {
        for (var round = 0; round < MaxRounds; round++)
        {
            var row = await RowAsync(cancellationToken);
            if (row?.WrappedKey is null && _configured is not null)
            {
                return null;
            }

            if (signing.IsEphemeral)
            {
                Tell(Notice.Ephemeral, LogEphemeral);
                return null;
            }

            if (row?.WrappedKey is not { } wrapped)
            {
                // A token that is already stored was not written with a generated key: a new one would only hide that.
                if (await db.Connections.AnyAsync(cancellationToken))
                {
                    if ((await RowAsync(cancellationToken))?.WrappedKey is not null)
                    {
                        // Another instance made the key and stored a token between the two readings.
                        continue;
                    }

                    Tell(Notice.ConfiguredMissing, LogConfiguredMissing);
                    return null;
                }

                if (!writing)
                {
                    return null;
                }

                await StoreAsync(row, cancellationToken);
                continue;
            }

            if (memory.Generated is { } known && known.Wrapped.AsSpan().SequenceEqual(wrapped))
            {
                return known.Key;
            }

            if (await UnwrapAsync(row, wrapped, cancellationToken) is { } key)
            {
                memory.Generated = new(wrapped, key);
                memory.Solved(Notice.Unreadable);
                memory.Solved(Notice.ConfiguredMissing);
                return key;
            }

            if (!writing || !options.Value.ReplaceUnreadableKey)
            {
                Tell(Notice.Unreadable, l => LogUnreadable(l, row.WrappingKeyId));
                return null;
            }

            if (await StoreAsync(row, cancellationToken))
            {
                LogReplaced(logger);
            }
        }

        return null;
    }

    /// <summary>
    /// Draws a key and stores it if the row is still the one read. Who loses throws the drawn key away: the caller reads the row again and
    /// uses what is there.
    /// </summary>
    private async Task<bool> StoreAsync(ClimateTokenKey? read, CancellationToken cancellationToken)
    {
        var drawn = Wrap(RandomNumberGenerator.GetBytes(ClimateCipher.KeyLength));
        return read is null
            ? await db.Database.ExecuteSqlAsync(
                $"INSERT INTO climate.token_key (id, salt, wrapped_key, wrapping_key_id, updated_at) VALUES ({ClimateTokenKey.OnlyId}, {drawn.Salt}, {drawn.WrappedKey}, {drawn.WrappingKeyId}, {drawn.UpdatedAt}) ON CONFLICT (id) DO NOTHING",
                cancellationToken) > 0
            : await UpdateAsync(read.WrappedKey, drawn, cancellationToken);
    }

    private async Task<bool> UpdateAsync(byte[]? read, ClimateTokenKey next, CancellationToken cancellationToken) =>
        await db.TokenKeys.Where(k => k.WrappedKey == read).ExecuteUpdateAsync(
            set => set.SetProperty(k => k.Salt, next.Salt)
                .SetProperty(k => k.WrappedKey, next.WrappedKey)
                .SetProperty(k => k.WrappingKeyId, next.WrappingKeyId)
                .SetProperty(k => k.UpdatedAt, next.UpdatedAt),
            cancellationToken) > 0;

    /// <summary>
    /// Opens the key with the current signing key or the previous one. When it was the previous, the row passes to the current: an instance
    /// that only knows an older key cannot open the row, so it never gets here.
    /// </summary>
    private async Task<byte[]?> UnwrapAsync(ClimateTokenKey row, byte[] wrapped, CancellationToken cancellationToken)
    {
        foreach (var candidate in signing.ValidationKeys.OfType<SymmetricSecurityKey>())
        {
            var wrapping = WrappingKey(candidate, row.Salt);
            var key = ClimateCipher.Open(wrapping, BoundTo(row.WrappingKeyId), wrapped);
            CryptographicOperations.ZeroMemory(wrapping);
            if (key is null)
            {
                continue;
            }

            if (!ReferenceEquals(candidate, signing.SigningCredentials.Key))
            {
                await UpdateAsync(wrapped, Wrap(key), cancellationToken);
            }

            return key;
        }

        return null;
    }

    private ClimateTokenKey Wrap(byte[] key)
    {
        var current = (SymmetricSecurityKey)signing.SigningCredentials.Key;
        var salt = RandomNumberGenerator.GetBytes(ClimateCipher.KeyLength);
        var wrapping = WrappingKey(current, salt);
        var wrapped = ClimateCipher.Seal(wrapping, BoundTo(current.KeyId), key);
        CryptographicOperations.ZeroMemory(wrapping);
        return new() { Salt = salt, WrappedKey = wrapped, WrappingKeyId = current.KeyId, UpdatedAt = time.GetUtcNow() };
    }

    private static byte[] WrappingKey(SymmetricSecurityKey signingKey, byte[]? salt) =>
        HKDF.DeriveKey(HashAlgorithmName.SHA256, signingKey.Key, ClimateCipher.KeyLength, salt, WrappingLabel);

    private static byte[] BoundTo(string? keyId) => Encoding.UTF8.GetBytes(keyId ?? string.Empty);

    private async Task RecordCheckAsync(byte[] configured, CancellationToken cancellationToken)
    {
        await db.Database.ExecuteSqlAsync(
            $"INSERT INTO climate.token_key (id, configured_check, updated_at) VALUES ({ClimateTokenKey.OnlyId}, {CheckOf(configured)}, {time.GetUtcNow()}) ON CONFLICT (id) DO UPDATE SET configured_check = excluded.configured_check, updated_at = excluded.updated_at WHERE token_key.configured_check IS DISTINCT FROM excluded.configured_check",
            cancellationToken);
        memory.CheckRecorded = true;
    }

    private static byte[] CheckOf(byte[] configured) => HMACSHA256.HashData(configured, CheckLabel);

    /// <summary>The token passes to the configured key, unless the person connected again meanwhile.</summary>
    private async Task RewriteAsync(ClimateConnection connection, string token, byte[] configured, CancellationToken cancellationToken)
    {
        await RecordCheckAsync(configured, cancellationToken);
        var encrypted = Protect(configured, connection.UserId, token);
        await db.Connections.Where(c => c.UserId == connection.UserId && c.Token == connection.Token)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.Token, encrypted), cancellationToken);
    }

    /// <summary>Once for each stored token: a person who connects again and fails again is another one.</summary>
    private async Task TellUnreadableAsync(ClimateConnection connection, CancellationToken cancellationToken)
    {
        if (!memory.FirstTime((connection.UserId, connection.UpdatedAt)))
        {
            return;
        }

        if ((await RowAsync(cancellationToken))?.ConfiguredCheck is { } check
            && (_configured is null || !CryptographicOperations.FixedTimeEquals(check, CheckOf(_configured))))
        {
            LogTokenOfAnotherConfigured(logger);
        }
        else
        {
            LogTokenUnreadable(logger);
        }
    }

    private void Tell(Notice notice, Action<ILogger> write)
    {
        if (memory.FirstTime(notice))
        {
            write(logger);
        }
    }
}
