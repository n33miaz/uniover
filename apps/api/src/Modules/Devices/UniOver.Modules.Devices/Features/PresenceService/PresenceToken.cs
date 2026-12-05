using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PresenceService;

/// <summary>O token de presença em texto claro: sai uma vez, nesta resposta, e no banco fica só o hash.</summary>
internal sealed record PresenceTokenResponse(string Token);

/// <summary>
/// Emite e tira o token de presença de um agente (ADR 0025). Quem pede é o próprio agente, com o token de dispositivo:
/// o passo de instalação do serviço roda no PC já pareado, e os PCs pareados antes deste recurso não precisam parear de
/// novo. O token novo fica pendente e só vale de vez no primeiro uso; tirar o token fecha a conexão de presença viva.
/// </summary>
internal sealed class PresenceTokenHandler(
    DevicesDbContext db,
    IDeviceTokenCache cache,
    PairingAuditWriter audit,
    PresenceServiceStates states,
    TimeProvider time)
{
    /// <summary>
    /// O token novo, ou nulo quando o agente não existe, não é o da rota, foi revogado ou ainda não recebeu o token de
    /// dispositivo.
    /// </summary>
    public async Task<string?> IssueAsync(Guid agentKey, string agentSlug, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(client);

        var agent = await db.Agents.SingleOrDefaultAsync(a => a.Id == agentKey, cancellationToken);
        if (agent is null || agent.Slug != agentSlug || agent.IsRevoked || agent.TokenHash is null)
        {
            return null;
        }

        var (token, hash) = DeviceSecrets.NewPresenceToken();
        agent.IssuePresenceToken(hash, time.GetUtcNow());
        audit.Add(PairingEvents.PresenceTokenIssued, client, agentId: agent.Id);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            // A revogação do agente venceu (a versão é a mesma de RevokedAt): nenhum token nasce para um agente revogado.
            db.ChangeTracker.Clear();
            return null;
        }

        return token;
    }

    /// <summary>Tira o token de presença (o em uso e o pendente). <c>false</c> quando o agente não existe ou não é o da rota.</summary>
    public async Task<bool> RevokeAsync(Guid agentKey, string agentSlug, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(client);

        var agent = await db.Agents.SingleOrDefaultAsync(a => a.Id == agentKey, cancellationToken);
        if (agent is null || agent.Slug != agentSlug)
        {
            return false;
        }

        if (agent.RevokePresenceToken())
        {
            // As duas colunas vão na gravação mesmo que uma já fosse nula na leitura: uma promoção do pendente entre a
            // leitura e a gravação (o primeiro uso do token novo) não deixa o token promovido valendo.
            db.Entry(agent).Property(a => a.PresenceTokenHash).IsModified = true;
            db.Entry(agent).Property(a => a.PresencePendingHash).IsModified = true;
            audit.Add(PairingEvents.PresenceTokenRevoked, client, agentId: agent.Id);
            try
            {
                await db.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateConcurrencyException)
            {
                // A revogação do agente venceu: ela já invalida o token de presença junto.
                db.ChangeTracker.Clear();
            }
        }

        // O token de presença não fica em cache (é conferido no banco a cada abertura); o do agente, sim, e sai junto. A
        // conexão viva do serviço não continua falando com um token que já não vale.
        cache.Invalidate(agent.Id);
        await states.CloseAsync(agent.Slug, AgentCloseReason.Revoked, cancellationToken);
        return true;
    }
}

internal static class PresenceTokenEndpoints
{
    public const string Route = "/agents/{agentId}/presence-token";

    /// <summary>
    /// <c>POST</c> emite e <c>DELETE</c> tira o token de presença. Só o token de dispositivo do próprio agente abre estas
    /// rotas (a política do canal do agente): o JWT do dono e o próprio token de presença dão 401.
    /// </summary>
    public static void MapPresenceToken(this IEndpointRouteBuilder group)
    {
        group.MapPost(Route, IssueAsync)
            .RequireAuthorization(DeviceAuth.AgentPolicy)
            .RequireRateLimiting(RateLimitPolicies.Pairing)
            .Produces<PresenceTokenResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

        group.MapDelete(Route, RevokeAsync)
            .RequireAuthorization(DeviceAuth.AgentPolicy)
            .RequireRateLimiting(RateLimitPolicies.Pairing)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);
    }

    // `agentId` (o slug da rota) já foi conferido pela política; o handler confere de novo contra o agente do token.
    private static async Task<IResult> IssueAsync(string agentId, HttpContext http, PresenceTokenHandler handler, CancellationToken cancellationToken)
    {
        if (AgentKey(http) is not { } key)
        {
            return Results.Problem(statusCode: StatusCodes.Status401Unauthorized);
        }

        var token = await handler.IssueAsync(key, agentId, ClientInfo.From(http), cancellationToken);
        if (token is null)
        {
            return Results.Problem(statusCode: StatusCodes.Status403Forbidden, title: "Este agente não pode receber token de presença.");
        }

        // Segredo na resposta: nenhum cache no caminho pode guardá-la.
        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(new PresenceTokenResponse(token));
    }

    private static async Task<IResult> RevokeAsync(string agentId, HttpContext http, PresenceTokenHandler handler, CancellationToken cancellationToken)
    {
        if (AgentKey(http) is not { } key)
        {
            return Results.Problem(statusCode: StatusCodes.Status401Unauthorized);
        }

        return await handler.RevokeAsync(key, agentId, ClientInfo.From(http), cancellationToken)
            ? TypedResults.NoContent()
            : Results.Problem(statusCode: StatusCodes.Status403Forbidden);
    }

    private static Guid? AgentKey(HttpContext http) =>
        Guid.TryParse(http.User.FindFirstValue(DeviceAuth.KeyClaim), out var key) ? key : null;
}
