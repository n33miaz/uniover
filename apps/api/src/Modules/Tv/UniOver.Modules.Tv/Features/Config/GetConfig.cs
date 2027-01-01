using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Config;

internal sealed class GetConfigHandler(TvConfigView view, TvSelectionService selection)
{
    /// <summary>
    /// Describes the default TV, and so its PC, only to who sees it other than from a family; to anybody else it is as if none were set, and only their PCs are listed.
    /// Reads the row the account sees, not the cached default, which may still name the PC of before a change elsewhere.
    /// </summary>
    public async Task<TvConfigResponse> HandleAsync(Guid userId, CancellationToken cancellationToken)
    {
        var tv = (await selection.ListVisibleAsync(userId, cancellationToken)).FirstOrDefault(t => t.IsDefault && !t.IsOnlyReceived);
        var binding = tv is null ? TvAgentBinding.NotConfigured : new TvAgentBinding(tv.IsAppOnly ? null : tv.AgentSlug, tv.Name, TvAgentSource.Saved);
        return await view.ReadAsync(binding, userId, cancellationToken);
    }

    public Task<OwnTvAgentsResponse> ListOwnAsync(Guid userId, CancellationToken cancellationToken) =>
        view.ReadOwnAsync(userId, cancellationToken);
}

internal static class GetConfigEndpoint
{
    /// <summary>
    /// Só o administrador: a resposta traz os computadores pareados do sistema. Sem política de permissão da TV de
    /// propósito: configurar a TV não é uma ação de quem a usa, e uma rota nova sem política já seria só do administrador.
    /// </summary>
    public static void MapGetConfig(this IEndpointRouteBuilder group)
    {
        group.MapGet("/config", async (HttpRequest request, ICurrentUser current, GetConfigHandler handler, CancellationToken cancellationToken) =>
                LegacyConfigRoute.RejectTvId(request) ?? (current.UserId is { } userId
                    ? TypedResults.Ok(await handler.HandleAsync(userId, cancellationToken))
                    : TvProblems.Unauthenticated()))
            .RequireAuthorization(UniOverAuth.OwnerPolicy)
            .Produces<TvConfigResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

        // Any account with the TV module: its own PCs and the ones shared with it, each with the TV it drives. Kept apart from GET /config, whose
        // answer describes the default TV and the PC behind it, so that data never depends on a filter by role.
        group.MapGet("/config/agent", async (HttpRequest request, ICurrentUser current, GetConfigHandler handler, CancellationToken cancellationToken) =>
                LegacyConfigRoute.RejectTvId(request) ?? (current.UserId is { } userId
                    ? TypedResults.Ok(await handler.ListOwnAsync(userId, cancellationToken))
                    : TvProblems.Unauthenticated()))
            .RequireAuthorization(TvAuth.Module)
            .Produces<OwnTvAgentsResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);
    }
}

internal static class LegacyConfigRoute
{
    public static IResult? RejectTvId(HttpRequest request) => request.Query.ContainsKey("tvId")
        ? Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: "Esta rota não aceita a seleção de TV.")
        : null;
}
