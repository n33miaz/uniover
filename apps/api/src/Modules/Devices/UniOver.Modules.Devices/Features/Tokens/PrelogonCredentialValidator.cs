using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.Tokens;

/// <summary>
/// Validates the credential of the network component of the sign-in screen (ADR 0046) when its channel opens, with the rules of
/// <see cref="PresenceTokenValidator"/>: no cache, the same limit of invalid attempts, and the pending one takes the place of the one
/// in use on its first use.
/// </summary>
internal sealed class PrelogonCredentialValidator(DevicesDbContext db, IDeviceTokenAttemptGuard guard)
{
    public async Task<DeviceTokenValidation> ValidateAsync(string? credential, string clientKey, CancellationToken cancellationToken)
    {
        var hash = DeviceSecrets.HashPresentedPrelogonCredential(credential);
        if (hash is null)
        {
            return DeviceTokenValidation.Unknown;
        }

        if (guard.IsBlocked(clientKey, out var retryAfter))
        {
            return DeviceTokenValidation.Throttled(retryAfter);
        }

        var agent = await db.Agents.AsNoTracking()
            .Where(a => a.PrelogonCredentialHash == hash || a.PrelogonPendingHash == hash)
            .Select(a => new { a.Id, a.Slug, a.PrelogonCredentialHash, a.PrelogonPendingHash, a.RevokedAt })
            .SingleOrDefaultAsync(cancellationToken);
        var pending = agent is not null && DeviceSecrets.Matches(agent.PrelogonPendingHash, hash);
        if (agent is null || (!pending && !DeviceSecrets.Matches(agent.PrelogonCredentialHash, hash)))
        {
            guard.RecordFailure(clientKey);
            return DeviceTokenValidation.Unknown;
        }

        if (agent.RevokedAt is not null)
        {
            guard.RecordFailure(clientKey);
            return new DeviceTokenValidation(TokenCheck.Revoked, agent.Id, agent.Slug);
        }

        // Conditional: a new credential or a revocation in between leaves this one without a place.
        if (pending && await db.Agents
            .Where(a => a.Id == agent.Id && a.PrelogonPendingHash == hash && a.RevokedAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(a => a.PrelogonCredentialHash, hash).SetProperty(a => a.PrelogonPendingHash, (byte[]?)null),
                cancellationToken) == 0)
        {
            guard.RecordFailure(clientKey);
            return DeviceTokenValidation.Unknown;
        }

        return new DeviceTokenValidation(TokenCheck.Valid, agent.Id, agent.Slug);
    }

    /// <summary>Whether the credential is still the one in use on this PC: another one may have taken its place since the opening began.</summary>
    public Task<bool> IsCurrentAsync(string slug, byte[] hash, CancellationToken cancellationToken) =>
        db.Agents.AnyAsync(a => a.Slug == slug && a.PrelogonCredentialHash == hash && a.RevokedAt == null, cancellationToken);
}
