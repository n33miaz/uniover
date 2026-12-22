using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>O computador e a TV, achada por ele na rede, que ele deve passar a controlar (o id opaco da procura).</summary>
internal sealed record SelectNearbyTvRequest(string? AgentSlug, string? TvId);

/// <summary>
/// <c>Status</c>: <c>ok</c> (o agente trocou de TV e reinicia para usá-la), <c>offline</c>, <c>unsupported</c> (agente
/// antigo), <c>not_found</c> (a TV não está mais na rede dele) ou <c>failed</c>.
/// </summary>
internal sealed record SelectNearbyTvResponse(string Status);

/// <summary>
/// Ao adicionar uma TV, qualquer TV que o computador achou na rede dele pode ser escolhida, não só a que ele já controla:
/// a API manda o id opaco ao agente (<c>tv.select.v1</c>) e ele passa a controlá-la. Só nos computadores que
/// <see cref="TvLinkedAgents.SearchableSlugsAsync"/> dá à conta, e nenhum endereço passa por aqui.
/// </summary>
internal sealed partial class SelectNearbyTvHandler(
    ITvCommandSender sender, IAgentPresenceReader presence, ITvCommandAudit audit, TimeProvider time)
{
    /// <summary>O agente procura de novo na rede (até uns 8 s por placa) antes de trocar.</summary>
    public static readonly TimeSpan SelectTimeout = TimeSpan.FromSeconds(30);

    public const string NotFoundCode = "tv_not_found";

    [GeneratedRegex("^[0-9a-f]{16}$")]
    public static partial Regex OpaqueId();

    public async Task<SelectNearbyTvResponse> SelectAsync(
        TvCommandOrigin origin, string agentSlug, string tvId, CancellationToken cancellationToken)
    {
        var info = presence.Get(agentSlug);
        if (info is null || !info.Connected)
        {
            return new SelectNearbyTvResponse("offline");
        }

        if (!info.Capabilities.Contains(TvCapabilities.SelectV1, StringComparer.Ordinal))
        {
            return new SelectNearbyTvResponse("unsupported");
        }

        var outcome = await sender.RequestAsync(agentSlug, TvMessages.Select(tvId), SelectTimeout, cancellationToken);
        await audit.RecordAsync(
            CommandAuditEntry.Create(
                origin.UserId, agentSlug, TvCommandNames.Select, null, outcome.IsDelivered,
                outcome.IsDelivered ? null : outcome.ErrorCode ?? outcome.Status.ToString(),
                (int)outcome.Latency.TotalMilliseconds, origin.Client, time.GetUtcNow(), Guid.Empty),
            cancellationToken);
        if (outcome.IsDelivered)
        {
            return new SelectNearbyTvResponse("ok");
        }

        return new SelectNearbyTvResponse(string.Equals(outcome.ErrorCode, NotFoundCode, StringComparison.Ordinal) ? "not_found" : "failed");
    }
}

internal static class SelectNearbyTvEndpoint
{
    public static void MapSelectNearbyTv(this IEndpointRouteBuilder group) =>
        group.MapPost("/tvs/nearby/select", SelectAsync).RequireAuthorization(TvAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<SelectNearbyTvResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> SelectAsync(
        SelectNearbyTvRequest request, ICurrentUser current, HttpContext http, SelectNearbyTvHandler handler,
        TvLinkedAgents linked, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        if (!BindAgentValidator.IsPlausibleSlug(request.AgentSlug))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: BindAgentValidator.AgentRefused);
        }

        // Só o id opaco da procura: um endereço ou MAC nunca chega ao agente por aqui.
        if (request.TvId is null || !SelectNearbyTvHandler.OpaqueId().IsMatch(request.TvId))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: "TV inválida.");
        }

        // Um PC que a conta não alcança: a mesma resposta de um PC que não existe, sem nada chegar ao agente.
        if (!await linked.CanSearchAsync(
            origin.UserId, TvLinkedAgents.IsAdministrator(http.User), request.AgentSlug!, cancellationToken))
        {
            return Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "PC não encontrado.");
        }

        return TypedResults.Ok(await handler.SelectAsync(origin, request.AgentSlug!, request.TvId, cancellationToken));
    }
}
