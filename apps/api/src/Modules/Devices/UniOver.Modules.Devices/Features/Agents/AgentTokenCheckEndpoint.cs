using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>O agente do token verificado: o slug que o PC guardou no pareamento.</summary>
internal sealed record AgentTokenCheckResponse(string AgentId);

internal static class AgentTokenCheckEndpoint
{
    public const string Route = "/agents/{agentId}/token";

    /// <summary>
    /// <c>GET /api/v1/devices/agents/{agentId}/token</c>: o agente confere o próprio token de dispositivo (o <c>GET /agents</c> é do dono e
    /// recusa o token do agente). A política do canal do agente decide tudo: 200 token válido, 401 token que não existe (ou JWT, ou sem
    /// cabeçalho), 403 token revogado ou de outro agente. Não lê nada além da validação do token (que já tem cache) e nunca devolve segredo.
    /// O limite é o <c>agent-token</c>, balde próprio: conferir o token de um PC já pareado não gasta a cota do pareamento, e um
    /// pareamento em curso não deixa as conferências sem resposta.
    /// </summary>
    public static void MapAgentTokenCheck(this IEndpointRouteBuilder group) =>
        // agentId is bound only so the contract declares it: the agent policy already matched it against the token.
        group.MapGet(Route, (string agentId, HttpContext http) =>
            {
                _ = agentId;
                http.Response.Headers.CacheControl = "no-store";
                return TypedResults.Ok(new AgentTokenCheckResponse(http.User.FindFirstValue(DeviceAuth.SlugClaim) ?? string.Empty));
            })
            .RequireAuthorization(DeviceAuth.AgentPolicy)
            .RequireRateLimiting(RateLimitPolicies.AgentToken)
            .Produces<AgentTokenCheckResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
}
