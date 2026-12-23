using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Households;

internal sealed record HouseholdNameRequest(string? Name);

internal sealed record HouseholdTokenRequest(string? Token);

internal sealed record HouseholdOwnerRequest(Guid UserId);

/// <param name="Role"><c>owner</c> or <c>member</c>: the role of who asks.</param>
internal sealed record HouseholdResponse(Guid Id, string Name, string Role, IReadOnlyList<HouseholdMemberResponse> Members);

internal sealed record HouseholdMemberResponse(Guid UserId, string DisplayName, bool IsOwner, DateTimeOffset JoinedAt);

/// <param name="Token">The secret of the link: only here, once.</param>
internal sealed record HouseholdInviteCreatedResponse(Guid Id, string Token, DateTimeOffset ExpiresAt);

internal sealed record HouseholdInviteResponse(Guid Id, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt);

internal sealed record HouseholdInvitePreviewResponse(string Name, DateTimeOffset ExpiresAt);

internal static class HouseholdEndpoints
{
    public static void MapHouseholds(this IEndpointRouteBuilder identity)
    {
        var group = identity.MapGroup("/household");

        group.MapGet("", async (ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                current.UserId is not { } userId ? IdentityProblems.Unauthenticated()
                : await households.GetAsync(userId, ct) is { } household ? TypedResults.Ok(household)
                : TypedResults.NoContent())
            .ForAccounts().Produces<HouseholdResponse>().Produces(StatusCodes.Status204NoContent);

        group.MapPost("", async (
                HouseholdNameRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                Household.NormalizeName(request?.Name) is { Value: { } name }
                    ? await BodyAsync(current, households, id => households.CreateAsync(id, name, ClientInfo.From(http), ct), ct)
                    : HouseholdProblems.InvalidName())
            .ForAccounts().RequireIdempotency<IdentityDbContext>()
            .Produces<HouseholdResponse>().ProducesProblem(StatusCodes.Status400BadRequest);

        group.MapPut("", async (
                HouseholdNameRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                Household.NormalizeName(request?.Name) is { Value: { } name }
                    ? await EmptyAsync(current, id => households.RenameAsync(id, name, ClientInfo.From(http), ct))
                    : HouseholdProblems.InvalidName())
            .Confirmed(StepUpActions.HouseholdManage).Writes().ProducesProblem(StatusCodes.Status400BadRequest);

        group.MapDelete("", (HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.DeleteAsync(id, ClientInfo.From(http), ct)))
            .Confirmed(StepUpActions.HouseholdManage).Writes();

        // No idempotency record: the answer carries the secret of the invite.
        group.MapPost("/invites", async (HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
            {
                if (current.UserId is not { } userId)
                {
                    return IdentityProblems.Unauthenticated();
                }

                http.Response.Headers.CacheControl = "no-store";
                var (status, invite) = await households.InviteAsync(userId, ClientInfo.From(http), ct);
                return status == HouseholdStatus.Done ? TypedResults.Ok(invite) : HouseholdProblems.For(status);
            })
            .Confirmed(StepUpActions.HouseholdInvite)
            .Produces<HouseholdInviteCreatedResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);

        group.MapGet("/invites", async (ICurrentUser current, HouseholdService households, CancellationToken ct) =>
            {
                if (current.UserId is not { } userId)
                {
                    return IdentityProblems.Unauthenticated();
                }

                var (status, invites) = await households.ListInvitesAsync(userId, ct);
                return status == HouseholdStatus.Done ? TypedResults.Ok(invites) : HouseholdProblems.For(status);
            })
            .ForAccounts().Produces<IReadOnlyList<HouseholdInviteResponse>>().ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPost("/invites/{id:guid}/revoke", (
                Guid id, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, userId => households.RevokeInviteAsync(userId, id, ClientInfo.From(http), ct)))
            .ForAccounts().Writes().ProducesProblem(StatusCodes.Status410Gone);

        // The token travels in the body, never in the address, here and in the acceptance.
        group.MapPost("/invites/preview", async (
                HouseholdTokenRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
            {
                if (current.UserId is not { } userId)
                {
                    return IdentityProblems.Unauthenticated();
                }

                http.Response.Headers.CacheControl = "no-store";
                var (status, invite) = await households.PreviewAsync(userId, request?.Token, ct);
                return status == HouseholdStatus.Done ? TypedResults.Ok(invite) : HouseholdProblems.For(status);
            })
            .ForAccounts(RateLimitPolicies.HouseholdInvite)
            .Produces<HouseholdInvitePreviewResponse>().ProducesProblem(StatusCodes.Status410Gone);

        group.MapPost("/invites/accept", (
                HouseholdTokenRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                BodyAsync(current, households, id => households.AcceptAsync(id, request?.Token, ClientInfo.From(http), ct), ct))
            .ForAccounts(RateLimitPolicies.HouseholdInvite).RequireIdempotency<IdentityDbContext>()
            .Produces<HouseholdResponse>().ProducesProblem(StatusCodes.Status410Gone);

        group.MapPost("/members/{userId:guid}/remove", (
                Guid userId, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.RemoveMemberAsync(id, userId, ClientInfo.From(http), ct)))
            .Confirmed(StepUpActions.HouseholdManage).Writes();

        group.MapPost("/leave", (HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.LeaveAsync(id, ClientInfo.From(http), ct)))
            .ForAccounts().Writes();

        group.MapPost("/owner", (
                HouseholdOwnerRequest request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.TransferAsync(id, request.UserId, ClientInfo.From(http), ct)))
            .Confirmed(StepUpActions.HouseholdManage).Writes().ProducesProblem(StatusCodes.Status400BadRequest);
    }

    /// <summary>Any active account; each action checks membership and ownership in the database.</summary>
    private static RouteHandlerBuilder ForAccounts(this RouteHandlerBuilder route, string rateLimit = RateLimitPolicies.Commands) =>
        route.RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy).Limited(rateLimit);

    private static RouteHandlerBuilder Confirmed(this RouteHandlerBuilder route, string action) =>
        route.RequireAuthorization(StepUp.Policy(action)).Limited(RateLimitPolicies.Commands);

    private static RouteHandlerBuilder Limited(this RouteHandlerBuilder route, string rateLimit) =>
        route.RequireRateLimiting(rateLimit)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static RouteHandlerBuilder Writes(this RouteHandlerBuilder route) =>
        route.RequireIdempotency<IdentityDbContext>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound);

    private static async Task<IResult> EmptyAsync(ICurrentUser current, Func<Guid, Task<HouseholdStatus>> change)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        var status = await change(userId);
        return status == HouseholdStatus.Done ? TypedResults.NoContent() : HouseholdProblems.For(status);
    }

    private static async Task<IResult> BodyAsync(
        ICurrentUser current, HouseholdService households, Func<Guid, Task<HouseholdStatus>> change, CancellationToken ct)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        var status = await change(userId);
        return status == HouseholdStatus.Done
            ? TypedResults.Ok(await households.GetAsync(userId, ct))
            : HouseholdProblems.For(status);
    }
}
