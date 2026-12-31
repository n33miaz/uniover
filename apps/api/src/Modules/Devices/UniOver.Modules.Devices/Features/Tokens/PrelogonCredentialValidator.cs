using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;

namespace UniOver.Modules.Devices.Features.Tokens;

/// <summary>
/// Validates the credential of the network component of the sign-in screen (ADR 0046) when its channel opens, with the rules of
/// <see cref="PresenceTokenValidator"/>: no cache and the same limit of invalid attempts. Validating changes nothing: the pending one
/// takes the place of the one in use only when its channel opens (<see cref="TakeUseAsync"/>).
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
        if (agent is null
            || (!DeviceSecrets.Matches(agent.PrelogonPendingHash, hash) && !DeviceSecrets.Matches(agent.PrelogonCredentialHash, hash)))
        {
            guard.RecordFailure(clientKey);
            return DeviceTokenValidation.Unknown;
        }

        if (agent.RevokedAt is not null)
        {
            guard.RecordFailure(clientKey);
            return new DeviceTokenValidation(TokenCheck.Revoked, agent.Id, agent.Slug);
        }


        return new DeviceTokenValidation(TokenCheck.Valid, agent.Id, agent.Slug);
    }

    /// <summary>
    /// The channel of this PC opened with the credential: the pending one becomes the one in use. False when neither is this one any
    /// more, because of a new credential or a revocation since the opening began.
    /// </summary>
    public async Task<bool> TakeUseAsync(string slug, byte[] hash, CancellationToken cancellationToken) =>
        await db.Agents
            .Where(a => a.Slug == slug && a.PrelogonPendingHash == hash && a.RevokedAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(a => a.PrelogonCredentialHash, hash).SetProperty(a => a.PrelogonPendingHash, (byte[]?)null),
                cancellationToken) == 1
        || await db.Agents.AnyAsync(a => a.Slug == slug && a.PrelogonCredentialHash == hash && a.RevokedAt == null, cancellationToken);
}
