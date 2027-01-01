using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;

namespace UniOver.Modules.Tv.Features.Selection;

/// <summary>
/// Managing a TV belongs to the account that owns it (ADR 0043, step e). The role opens nothing here, and neither does having
/// been given the TV: who was given it uses it. The role only decides how the account confirms the riskier changes.
/// </summary>
internal static class TvOwnerAccess
{
    /// <summary>
    /// Any active account with the TV module reaches the route, and it only answers about a TV the account owns. The TV is the
    /// <c>id</c> of the route or, without one, the TV selected for the request.
    /// </summary>
    public static RouteHandlerBuilder RequireTvOwner(this RouteHandlerBuilder route) =>
        route.RequireAuthorization(TvAuth.Module).AddEndpointFilter(OnlyOwnerAsync);

    public static async Task<bool> OwnsAsync(this ITvOwnership ownership, Guid userId, Guid tvId, CancellationToken cancellationToken) =>
        (await ownership.OwnedAmongAsync(userId, [tvId], cancellationToken)).Contains(tvId);

    /// <summary>
    /// Null when the session recently confirmed the change: the administrator with the passkey, everybody else with the
    /// password. Otherwise the same 403 the authorization of a route gives, which makes the app ask and repeat the request.
    /// </summary>
    public static async Task<IResult?> MissingConfirmationAsync(HttpContext http)
    {
        var action = TvLinkedAgents.IsAdministrator(http.User) ? TvAuth.BindAgentAction : GuestStepUpActions.PairSelf;
        var confirmed = await http.RequestServices.GetRequiredService<IAuthorizationService>()
            .AuthorizeAsync(http.User, resource: null, new StepUpRequirement(action));
        return confirmed.Succeeded
            ? null
            : Results.Problem(new ProblemDetails
            {
                Status = StatusCodes.Status403Forbidden,
                Title = "Esta ação precisa ser confirmada.",
                Type = ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
                Extensions = { ["code"] = StepUp.RequiredCode, ["action"] = action },
            });
    }

    private static async ValueTask<object?> OnlyOwnerAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        if (http.RequestServices.GetRequiredService<ICurrentUser>().UserId is not { } userId)
        {
            return TvProblems.Unauthenticated();
        }

        Guid tvId;
        if (http.Request.RouteValues.TryGetValue("id", out var raw))
        {
            if (!Guid.TryParse(raw as string, out tvId))
            {
                return Results.NotFound();
            }
        }
        else
        {
            var selected = http.RequestServices.GetRequiredService<ITvCurrentSelection>().Current;
            if (!selected.IsPersisted)
            {
                // An installation with no TV: the route itself answers that there is none.
                return await next(context);
            }

            tvId = selected.Id;
        }

        var selections = http.RequestServices.GetRequiredService<TvSelectionService>();
        return await http.RequestServices.GetRequiredService<ITvOwnership>().OwnsAsync(userId, tvId, http.RequestAborted)
            && await selections.IsManagedAsync(userId, tvId, http.Request.Method, http.RequestAborted)
                ? await next(context)
                : TvProblems.NotFound(await selections.JoinedIntoAsync(userId, tvId, http.RequestAborted));
    }
}
