using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Security;

/// <summary>The session of an account that is being created: who accepts an invite is signed in with it.</summary>
internal sealed record NewSession(string AccessToken, int ExpiresInSeconds, string RefreshSecret, TimeSpan RefreshMaxAge)
{
    /// <summary>Adds it to the context, in the transaction of the caller, who saves.</summary>
    public static async Task<NewSession> AddAsync(
        IdentityDbContext db, AccessTokenIssuer tokens, IdentityModuleOptions settings, User user, ClientInfo client, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var familyId = IdGenerator.NewId();
        var (secret, hash) = SecretTokens.Generate();
        var expiresAt = settings.Refresh.ExpiryFor(now, now);
        db.RefreshTokens.Add(RefreshToken.Create(
            user.Id, familyId, hash, now, expiresAt, client.Ip, client.UserAgent, client.Platform, client.Installed));
        await DeviceKeyRegistration.AddAsync(db, familyId, user.Id, client, now, cancellationToken);

        var access = tokens.Issue(user.Id, familyId, user.Role, UniOverAuth.ApiAudience, settings.AccessLifetime, now);
        return new NewSession(access.Value, (int)settings.AccessLifetime.TotalSeconds, secret, expiresAt - now);
    }
}
