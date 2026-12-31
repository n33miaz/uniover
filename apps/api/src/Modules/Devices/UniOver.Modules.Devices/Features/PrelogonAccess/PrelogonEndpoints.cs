using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Features.UnlockApproval;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

internal sealed record PrelogonAvailabilityResponse(bool Available);

/// <summary>The offer of the app. Closed: a request with any other field is refused whole.</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record PrelogonSessionRequest(string? Sdp);

/// <summary>The answer of the PC, and the token of the offer that the first message of the direct channel presents.</summary>
internal sealed record PrelogonSessionResponse(Guid SessionId, string Sdp, string Token);

/// <summary>The result the PC gave to the proof; <paramref name="Reason"/> only in the refusal, with the values of the contract.</summary>
internal sealed record PrelogonApprovalResponse(bool Accepted, string? Reason);

internal static class PrelogonEndpoints
{
    private const string Sessions = "/agents/{id:guid}/prelogon/sessions";
    private const string Approval = Sessions + "/{sessionId:guid}/approval";

    /// <summary>The routes of the mode. While it is off each one answers 404 to whoever could use it.</summary>
    public static void MapPrelogonAccess(this RouteGroupBuilder group, IEndpointRouteBuilder endpoints, PrelogonSigner signer)
    {
        if (!signer.Available)
        {
            // The two that read are simply not mapped. For a write, the page of the app would answer 405 in the place of the 404.
            foreach (var (route, policy) in new[]
            {
                (PrelogonCredentialEndpoint.Route, PrelogonCredentialEndpoint.Policy),
                (Sessions, UnlockApprovalEndpoint.Policy),
                (Approval, UnlockApprovalEndpoint.Policy),
            })
            {
                group.MapPost(route, () => Results.NotFound())
                    .RequireAuthorization(policy)
                    .RequireRateLimiting(RateLimitPolicies.Maintenance)
                    .ExcludeFromDescription();
            }

            return;
        }

        group.MapPrelogonCredential();
        group.MapPrelogonChannel(endpoints);

        // The channel uses the slug and this one the id: a UUID always comes here.
        Common(group.MapGet("/agents/{id:guid}/prelogon", AvailableAsync))
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<PrelogonAvailabilityResponse>();

        Actions(group.MapPost(Sessions, OpenAsync))
            .Produces<PrelogonSessionResponse>()
            .ProducesValidationProblem();

        Actions(group.MapPost(Approval, ApproveAsync))
            .Produces<PrelogonApprovalResponse>();
    }

    // Any active account reaches the handler, which checks the permission and who paired the PC: these refusals stay in the audit.
    private static RouteHandlerBuilder Common(RouteHandlerBuilder route) => route
        .RequireAuthorization(UnlockApprovalEndpoint.Policy)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static RouteHandlerBuilder Actions(RouteHandlerBuilder route) => Common(route)
        .RequireRateLimiting(RateLimitPolicies.Maintenance)
        .ProducesProblem(StatusCodes.Status409Conflict)
        .ProducesProblem(StatusCodes.Status502BadGateway)
        .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
        .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    private static async Task<IResult> AvailableAsync(
        Guid id, ICurrentUser current, HttpContext http, PrelogonHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        return await handler.AvailableAsync(userId, id, cancellationToken) is { } available
            ? TypedResults.Ok(new PrelogonAvailabilityResponse(available))
            : TypedResults.NotFound();
    }

    private static async Task<IResult> OpenAsync(
        Guid id, PrelogonSessionRequest? request, ICurrentUser current, HttpContext http, PrelogonHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId || current.SessionId is not { } signInId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (string.IsNullOrWhiteSpace(request?.Sdp) || request.Sdp.Length > PcRtcValidator.MaxSdp)
        {
            return ProblemDetailsExtensions.ValidationProblem(
                new Dictionary<string, string[]> { ["sdp"] = ["Informe a oferta da conexão."] });
        }

        http.Response.Headers.CacheControl = "no-store";
        return await handler.OpenAsync(
            new PrelogonCaller(userId, signInId, http.User, id, ClientInfo.From(http)), request.Sdp, cancellationToken);
    }

    private static async Task<IResult> ApproveAsync(
        Guid id, Guid sessionId, ICurrentUser current, HttpContext http, PrelogonHandler handler, CancellationToken cancellationToken) =>
        current.UserId is { } userId && current.SessionId is { } signInId
            ? await handler.ApproveAsync(new PrelogonCaller(userId, signInId, http.User, id, ClientInfo.From(http)), sessionId, cancellationToken)
            : RemoteCareProblems.Unauthenticated();
}
