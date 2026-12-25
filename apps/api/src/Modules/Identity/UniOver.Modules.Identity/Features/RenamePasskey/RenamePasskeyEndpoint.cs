using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.ListPasskeys;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.RenamePasskey;

internal sealed record RenamePasskeyRequest(string? Name);

internal static class RenamePasskeyEndpoint
{
    public static void MapRenamePasskey(this IEndpointRouteBuilder group) =>
        group.MapPatch("/passkeys/{id:guid}", HandleAsync).RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<IdentityDbContext>()
            .Produces<PasskeySummary>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        Guid id,
        HttpContext http,
        ICurrentUser current,
        RenamePasskeyRequest? request,
        RenamePasskeyHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        var name = PasskeyRules.NormalizeName(request?.Name);
        if (name is null)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["name"] = [$"Informe um nome de até {PasskeyRules.MaxNameLength} caracteres."],
            });
        }

        var summary = await handler.HandleAsync(userId, id, name, ClientInfo.From(http), cancellationToken);
        return summary is null ? TypedResults.NotFound() : TypedResults.Ok(summary);
    }
}
