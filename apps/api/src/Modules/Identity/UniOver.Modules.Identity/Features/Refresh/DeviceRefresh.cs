using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Refresh;

/// <summary>O desafio de uso único (<c>id.nonce</c>) que o aparelho assina com a chave dele.</summary>
internal sealed record DeviceChallengeResponse(
    string Challenge,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int ExpiresIn);

/// <summary>
/// O fim da prova. <c>EndReason</c> só vem na recusa de quem não trouxe um cookie conhecido, e <c>CookieIsDead</c> diz que o cookie do
/// pedido já não serve a nenhuma sessão: os dois dependem só do cookie, nunca do que a chave revelou.
/// </summary>
internal sealed record DeviceRefreshResult(RefreshResult Refresh, string? EndReason = null, bool CookieIsDead = false);

/// <summary>
/// A prova do aparelho que não depende do cookie (ADR 0054): o navegador que perdeu o cookie, ou guarda um velho demais, assina um
/// desafio com a chave da sessão e recebe o próximo token no lugar do fim vivo da família. A cópia que alguém tenha do cookie deixa
/// de valer.
/// <para>
/// Toda recusa é igual por fora e não encerra nada: a chave pública não é segredo, e quem só a conhece não pode saber se ela é de uma
/// sessão nem tirar ninguém da conta. Uma sessão encerrada, por qualquer motivo, não tem token vivo e por isso nunca volta.
/// </para>
/// </summary>
internal sealed class DeviceRefreshHandler(
    IdentityDbContext db,
    RefreshRotation rotation,
    RefreshRecoveryService recovery,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    /// <summary>
    /// O desafio para uma chave, ou <c>null</c> se ela não é uma P-256. Não consulta sessão nenhuma: o trabalho e a resposta são os
    /// mesmos para uma chave conhecida e para uma desconhecida.
    /// </summary>
    public async Task<DeviceChallengeResponse?> IssueChallengeAsync(string? deviceKey, CancellationToken cancellationToken = default)
    {
        if (DeviceProof.NormalizeKey(deviceKey) is not { } key)
        {
            return null;
        }

        var now = time.GetUtcNow();
        var lifetime = options.Value.Refresh.ChallengeLifetime;
        await db.DeviceRefreshChallenges.Where(c => c.ExpiresAt < now).ExecuteDeleteAsync(cancellationToken);

        var (nonce, hash) = DeviceProof.NewNonce();
        var challenge = DeviceRefreshChallenge.Create(DeviceProof.KeyHash(key), hash, now, lifetime);
        db.DeviceRefreshChallenges.Add(challenge);
        await db.SaveChangesAsync(cancellationToken);
        return new DeviceChallengeResponse(DeviceProof.FormatChallenge(challenge.Id, nonce), (int)lifetime.TotalSeconds);
    }

    public async Task<DeviceRefreshResult> HandleAsync(RefreshCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var now = time.GetUtcNow();
        var cookie = SecretTokens.Hash(command.Secret) is { } hash
            ? await db.RefreshTokens.SingleOrDefaultAsync(t => t.TokenHash == hash, cancellationToken)
            : null;

        var result = await ProvenKeyAsync(command.Client, now, cancellationToken) is { } key
            ? await RenewAsync(key, cookie, command, now, cancellationToken)
            : null;
        if (result is { Status: RefreshStatus.Succeeded or RefreshStatus.Conflict })
        {
            return new DeviceRefreshResult(result);
        }

        return new DeviceRefreshResult(
            new RefreshResult(RefreshStatus.Unauthenticated),
            cookie is null ? RecoveryDenials.MissingOrUnknown(command.Secret) : null,
            cookie is null || cookie.RevokedAt is not null || cookie.Evaluate(now, options.Value.Refresh.ReuseGrace) == RefreshDecision.Expired);
    }

    /// <summary>
    /// A chave pública cuja posse o pedido provou, ou <c>null</c>. O desafio é gasto antes de a assinatura ser conferida (vale uma
    /// vez, errar o gasta), e nada disso olha para sessão alguma.
    /// </summary>
    private async Task<string?> ProvenKeyAsync(ClientInfo client, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (DeviceProof.NormalizeKey(client.DeviceKey) is not { } key
            || DeviceProof.ParseChallenge(client.RecoveryChallenge) is not { } presented)
        {
            return null;
        }

        var (id, nonceHash, keyHash) = (presented.Id, presented.NonceHash, DeviceProof.KeyHash(key));
        var consumed = await db.DeviceRefreshChallenges
            .Where(c => c.Id == id && c.NonceHash == nonceHash && c.KeyHash == keyHash && c.ConsumedAt == null && c.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s.SetProperty(c => c.ConsumedAt, now), cancellationToken);
        return consumed == 1 && DeviceProof.Verify(key, DeviceProof.DeviceMessage(key, id, presented.Nonce), client.RecoveryProof)
            ? key
            : null;
    }

    private async Task<RefreshResult?> RenewAsync(
        string key, RefreshToken? cookie, RefreshCommand command, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var policy = options.Value.Refresh;

        // Só a sessão mais nova do par: se ela acabou, uma anterior (entrada cuja resposta se perdeu) não a substitui. Um par
        // gravado para duas contas não identifica nenhuma.
        var owners = await db.RefreshDeviceKeys.AsNoTracking()
            .Where(k => k.PublicKey == key)
            .OrderByDescending(k => k.CreatedAt).ThenByDescending(k => k.FamilyId)
            .Select(k => new { k.FamilyId, k.UserId })
            .ToListAsync(cancellationToken);
        if (policy.RecoveryWindow <= TimeSpan.Zero || owners.Select(k => k.UserId).Distinct().Count() != 1)
        {
            return null;
        }

        var familyId = owners[0].FamilyId;
        var live = db.RefreshTokens.Where(t => t.FamilyId == familyId && t.UsedAt == null && t.RevokedAt == null);
        var seen = await live.Select(t => (Guid?)t.Id).SingleOrDefaultAsync(cancellationToken);

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await FamilyLock.AcquireAsync(db, familyId, cancellationToken);
        if (cookie is not null)
        {
            await db.Entry(cookie).ReloadAsync(cancellationToken);
        }

        // Sair, revogar, pausar, trocar a senha e o reuso revogam todos os tokens da família: sem fim vivo não há o que renovar.
        var token = await live.SingleOrDefaultAsync(cancellationToken);
        if (token is null || token.ExpiresAt <= now)
        {
            return null;
        }

        if (token.Id != seen)
        {
            // Outro pedido girou a sessão enquanto este esperava a trava: um vencedor só, e quem perdeu tenta de novo.
            return new RefreshResult(RefreshStatus.Conflict);
        }

        return await rotation.RotateAsync(
            token,
            cookie?.FamilyId == familyId ? cookie : null,
            await KeptFromAsync(cookie, familyId, command.Secret, now, policy, cancellationToken),
            command.Client, now, transaction, cancellationToken);
    }

    /// <summary>O motivo que encerraria a sessão se o aparelho não tivesse provado a chave: vai para o detalhe da trilha.</summary>
    private async Task<string> KeptFromAsync(
        RefreshToken? cookie, Guid familyId, string? secret, DateTimeOffset now, RefreshPolicy policy, CancellationToken cancellationToken)
    {
        if (cookie is null)
        {
            return RecoveryDenials.MissingOrUnknown(secret);
        }

        if (cookie.FamilyId != familyId)
        {
            return SessionEndReasons.UnknownToken;
        }

        var denial = (await recovery.CheckAsync(cookie, now, policy, cancellationToken)).Denial;
        return denial is null or RecoveryDenials.Revoked ? RecoveryDenials.NoProof : denial;
    }
}

internal static class DeviceRefreshEndpoints
{
    public static void MapDeviceRefresh(this IEndpointRouteBuilder group)
    {
        group.MapPost("/auth/refresh/device/challenge", ChallengeAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Refresh)
            .Produces<DeviceChallengeResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapPost("/auth/refresh/device", HandleAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Refresh)
            .Produces<RefreshResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static async Task<IResult> ChallengeAsync(HttpContext http, DeviceRefreshHandler handler, CancellationToken cancellationToken)
    {
        if (!IdentityProblems.HasClientHeader(http.Request))
        {
            return IdentityProblems.MissingClientHeader();
        }

        var challenge = await handler.IssueChallengeAsync(ClientInfo.From(http).DeviceKey, cancellationToken);
        return challenge is null ? IdentityProblems.InvalidDeviceKey() : TypedResults.Ok(challenge);
    }

    private static async Task<IResult> HandleAsync(
        HttpContext http,
        DeviceRefreshHandler handler,
        AuthCookieWriter cookies,
        SessionEndLog ends,
        CancellationToken cancellationToken)
    {
        if (!IdentityProblems.HasClientHeader(http.Request))
        {
            return IdentityProblems.MissingClientHeader();
        }

        http.Request.Cookies.TryGetValue(AuthCookieWriter.RefreshCookieName, out var secret);
        var client = ClientInfo.From(http);
        var result = await handler.HandleAsync(new RefreshCommand(secret, client), cancellationToken);
        switch (result.Refresh.Status)
        {
            case RefreshStatus.Succeeded:
                cookies.AppendRefresh(http.Response, result.Refresh.RefreshSecret!, result.Refresh.RefreshMaxAge);
                return TypedResults.Ok(new RefreshResponse(result.Refresh.AccessToken!, result.Refresh.ExpiresInSeconds, false));
            case RefreshStatus.Conflict:
                return IdentityProblems.Conflict();
            default:
                if (result.EndReason is not null)
                {
                    ends.Write(result.EndReason, client);
                }

                if (result.CookieIsDead)
                {
                    cookies.DeleteRejectedRefresh(http, client);
                }

                return IdentityProblems.Unauthenticated();
        }
    }
}
