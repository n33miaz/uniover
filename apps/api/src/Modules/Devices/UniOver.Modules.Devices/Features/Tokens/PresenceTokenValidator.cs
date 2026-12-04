using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.Tokens;

/// <summary>
/// Valida o token de presença apresentado pelo serviço de presença do PC (ADR 0025), na abertura da rota de presença. O
/// resultado tem a mesma forma do token de dispositivo, mas este token só vale ali: o esquema do agente não o aceita.
/// </summary>
public interface IPresenceTokenValidator
{
    Task<DeviceTokenValidation> ValidateAsync(string? token, string? clientKey, CancellationToken cancellationToken);
}

/// <summary>
/// Procura o hash entre o token em uso e o recém-emitido (pendente). O pendente, no primeiro uso, passa a ser o token em
/// uso e o anterior deixa de valer. Usa o mesmo cache curto e o mesmo teto de tentativas inválidas por origem do token de
/// dispositivo: revogar o agente invalida os dois de uma vez.
/// </summary>
internal sealed class PresenceTokenValidator(DevicesDbContext db, IDeviceTokenCache cache, IDeviceTokenAttemptGuard guard)
    : IPresenceTokenValidator
{
    /// <summary>Prefixo da chave no cache, para a entrada de presença nunca se passar pela do token de dispositivo.</summary>
    private const string CachePrefix = "presence:";

    public async Task<DeviceTokenValidation> ValidateAsync(string? token, string? clientKey, CancellationToken cancellationToken)
    {
        var hash = DeviceSecrets.HashPresentedPresenceToken(token);
        if (hash is null)
        {
            return DeviceTokenValidation.Unknown;
        }

        var key = CachePrefix + Convert.ToBase64String(hash);
        if (cache.TryGet(key, out var cached))
        {
            return cached;
        }

        if (clientKey is not null && guard.IsBlocked(clientKey, out var retryAfter))
        {
            return DeviceTokenValidation.Throttled(retryAfter);
        }

        var agent = await db.Agents.AsNoTracking()
            .Where(a => a.PresenceTokenHash == hash || a.PresencePendingHash == hash)
            .Select(a => new { a.Id, a.Slug, a.PresenceTokenHash, a.PresencePendingHash, a.RevokedAt })
            .SingleOrDefaultAsync(cancellationToken);

        var current = agent is not null && DeviceSecrets.Matches(agent.PresenceTokenHash, hash);
        var pending = agent is not null && DeviceSecrets.Matches(agent.PresencePendingHash, hash);
        if (agent is null || (!current && !pending))
        {
            RecordFailure(clientKey);
            return DeviceTokenValidation.Unknown;
        }

        if (agent.RevokedAt is not null)
        {
            RecordFailure(clientKey);
            return new DeviceTokenValidation(TokenCheck.Revoked, agent.Id, agent.Slug);
        }

        if (pending && !await PromoteAsync(agent.Id, hash, cancellationToken))
        {
            // Outra gravação (revogação, nova emissão) venceu entre a leitura e a promoção: este token já não é o pendente.
            RecordFailure(clientKey);
            return DeviceTokenValidation.Unknown;
        }

        var valid = new DeviceTokenValidation(TokenCheck.Valid, agent.Id, agent.Slug);
        cache.Store(key, valid);
        return valid;
    }

    /// <summary>
    /// O pendente vira o token em uso numa gravação só e condicionada: só se ele ainda é o pendente e o agente não foi
    /// revogado. Uma emissão nova ou uma revogação no meio fazem a promoção não acontecer (nada é sobrescrito).
    /// </summary>
    private async Task<bool> PromoteAsync(Guid agentId, byte[] hash, CancellationToken cancellationToken)
    {
        var promoted = await db.Agents
            .Where(a => a.Id == agentId && a.PresencePendingHash == hash && a.RevokedAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(a => a.PresenceTokenHash, hash).SetProperty(a => a.PresencePendingHash, (byte[]?)null),
                cancellationToken);
        if (promoted == 0)
        {
            return false;
        }

        // O token anterior pode estar no cache: sai junto com o resto das entradas deste agente.
        cache.Invalidate(agentId);
        return true;
    }

    private void RecordFailure(string? clientKey)
    {
        if (clientKey is not null)
        {
            guard.RecordFailure(clientKey);
        }
    }
}
