using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Refresh;

/// <summary>O único lugar que gira um token e emite o próximo, seja no refresh comum, na recuperação ou na prova do aparelho.</summary>
internal sealed class RefreshRotation(
    IdentityDbContext db,
    AccessTokenIssuer tokens,
    LoginAuditWriter audit,
    IOptions<IdentityModuleOptions> options)
{
    /// <summary>
    /// Troca <paramref name="token"/>, o fim vivo da família, por um novo. Quem chama já decidiu que pode, segura a trava da família
    /// e abriu a transação, que é confirmada aqui. <paramref name="recoveredDetail"/> preenchido diz que foi a chave do aparelho que
    /// manteve a sessão (vai para a trilha) e <paramref name="presented"/> é o cookie antigo que ele mostrou, se mostrou algum. Num
    /// refresh comum, a família sem chave registra a que veio no pedido.
    /// </summary>
    public async Task<RefreshResult> RotateAsync(
        RefreshToken token,
        RefreshToken? presented,
        string? recoveredDetail,
        ClientInfo client,
        DateTimeOffset now,
        IDbContextTransaction transaction,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(token);
        ArgumentNullException.ThrowIfNull(client);
        ArgumentNullException.ThrowIfNull(transaction);

        var settings = options.Value;
        var familyId = token.FamilyId;

        // O papel entra no JWT novo e a conta revogada não renova: o dono troca de papel ou revoga sem esperar o refresh vencer.
        // O teto absoluto sai da data do primeiro token da família (não há coluna própria para ele), lida no mesmo comando.
        var userId = token.UserId;
        var account = await db.Users
            .Where(u => u.Id == userId)
            .Select(u => new
            {
                u.Role,
                u.DisabledAt,
                u.PausedAt,
                FamilyStartedAt = db.RefreshTokens.Where(t => t.FamilyId == familyId).Min(t => t.CreatedAt),
            })
            .SingleOrDefaultAsync(cancellationToken);
        if (account is null || account.DisabledAt is not null || account.PausedAt is not null)
        {
            return new RefreshResult(RefreshStatus.Unauthenticated, EndReason: SessionEndReasons.AccountUnavailable);
        }

        var familyStartedAt = account.FamilyStartedAt;
        if (settings.Refresh.FamilyExpired(now, familyStartedAt))
        {
            return new RefreshResult(RefreshStatus.Unauthenticated, EndReason: SessionEndReasons.AbsoluteLimit);
        }

        var (secret, newHash) = SecretTokens.Generate();
        var expiresAt = settings.Refresh.ExpiryFor(now, familyStartedAt);
        var next = RefreshToken.Create(
            token.UserId, familyId, newHash, now, expiresAt, client.Ip, client.UserAgent,
            client.Platform, client.Installed);

        // O UPDATE condicional é o que garante UM vencedor quando duas requisições giram o mesmo token ao
        // mesmo tempo: só quem encontra used_at e revoked_at vazios consegue marcar.
        var tokenId = token.Id;
        var claimed = await db.RefreshTokens
            .Where(t => t.Id == tokenId && t.UsedAt == null && t.RevokedAt == null)
            .ExecuteUpdateAsync(
                s => s.SetProperty(t => t.UsedAt, now)
                    .SetProperty(t => t.ReplacedById, next.Id)
                    .SetProperty(t => t.RecoveredAt, recoveredDetail is not null ? now : (DateTimeOffset?)null),
                cancellationToken);
        if (claimed != 1)
        {
            return new RefreshResult(RefreshStatus.Conflict);
        }

        db.RefreshTokens.Add(next);
        var keyAccepted = false;
        if (recoveredDetail is not null)
        {
            // O token apresentado gastou a recuperação dele, e a conta dos pedidos de prova recomeça; o consumido acima nunca recupera.
            if (presented is not null && presented.Id != token.Id)
            {
                var presentedId = presented.Id;
                await db.RefreshTokens
                    .Where(t => t.Id == presentedId)
                    .ExecuteUpdateAsync(s => s.SetProperty(t => t.RecoveredAt, now), cancellationToken);
            }

            audit.Add(token.UserId, AuditEvents.RefreshRecovered, client, recoveredDetail);
        }
        else
        {
            audit.Add(token.UserId, AuditEvents.RefreshSucceeded, client);
            keyAccepted = await DeviceKeyRegistration.AddAsync(db, familyId, token.UserId, client, now, cancellationToken);
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        var access = tokens.Issue(token.UserId, familyId, account.Role, UniOverAuth.ApiAudience, settings.AccessLifetime, now);
        return new RefreshResult(
            RefreshStatus.Succeeded,
            access.Value,
            (int)settings.AccessLifetime.TotalSeconds,
            secret,
            expiresAt - now,
            DeviceKeyAccepted: keyAccepted);
    }
}
