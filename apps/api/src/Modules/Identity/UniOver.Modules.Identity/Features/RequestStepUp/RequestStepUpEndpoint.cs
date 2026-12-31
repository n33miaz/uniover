using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.RequestStepUp;

internal static class RequestStepUpEndpoint
{
    public static void MapRequestStepUp(this IEndpointRouteBuilder group) =>
        group.MapPost("/step-up/options", HandleAsync)
            .RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy)
            .RequireRateLimiting(RateLimitPolicies.Login)
            .Produces<RequestStepUpResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        ICurrentUser current,
        RequestStepUpRequest? request,
        RequestStepUpHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        if (!StepUp.IsValidAction(request?.Action))
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["action"] = ["Informe a ação: minúsculas, dígitos e '.' ou '-', até 64 caracteres."],
            });
        }

        if (StepUpActions.NeedsTarget(request!.Action!) != request.Target.HasValue)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["target"] = ["Informe o alvo só nas ações confirmadas para um alvo."],
            });
        }

        var result = await handler.HandleAsync(userId, request.Action!, request.Target, cancellationToken);
        return result.Status switch
        {
            RequestStepUpStatus.Issued => TypedResults.Ok(result.Response),
            RequestStepUpStatus.NoPasskey => IdentityProblems.NoPasskey(),
            RequestStepUpStatus.ActionNotAllowed => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["action"] = ["Esta ação não pode ser confirmada por esta conta."],
            }),
            _ => IdentityProblems.Unauthenticated(),
        };
    }
}
