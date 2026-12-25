using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

internal static class PcLidEndpoints
{
    /// <summary>
    /// Mapeia a escolha da tampa do notebook em <c>/api/v1/pc/power/lid</c>, com a permissão (<c>module:pc</c>) e o balde das rotas de energia.
    /// É um ajuste do PC, que continua valendo depois: só a conta que o pareou o lê e o muda.
    /// </summary>
    public static void MapPcLid(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup("/api/v1/pc/power").WithPcSelection();
        group.MapGet("/lid", ReadAsync).OnlyForTheOwner().Protected();
        group.MapPost("/lid", ChangeAsync).OnlyForTheOwner().Protected().ProducesProblem(StatusCodes.Status400BadRequest);
    }

    private static RouteHandlerBuilder Protected(this RouteHandlerBuilder builder) =>
        builder
            .RequireAuthorization(AccessPermissions.Policy(AccessPermissions.PcModule))
            .RequireRateLimiting(RateLimitPolicies.PcPower)
            .Produces<PcLidState>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    private static async Task<IResult> ReadAsync(
        ICurrentUser current, HttpContext http, PcLidHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        return await handler.ReadAsync(userId, ClientInfo.From(http), cancellationToken);
    }

    private static async Task<IResult> ChangeAsync(
        PcLidRequest? request, ICurrentUser current, HttpContext http, PcLidHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcLidValidator.Change(request);
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.ChangeAsync(userId, request!, ClientInfo.From(http), cancellationToken);
    }
}
