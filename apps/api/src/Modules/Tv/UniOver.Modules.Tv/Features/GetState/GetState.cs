using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Features.GetState;

internal sealed class GetStateHandler(TvStateProvider provider)
{
    public ValueTask<TvState> HandleAsync() => provider.CurrentAsync();
}

internal static class GetStateEndpoint
{
    public static void MapGetState(this IEndpointRouteBuilder group) =>
        group.MapGet("/state", async (GetStateHandler handler) =>
                TypedResults.Ok(await handler.HandleAsync()))
            .RequireAuthorization(TvAuth.Module)
            .Produces<TvState>()
            .ProducesProblem(StatusCodes.Status401Unauthorized);
}
