using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Audit;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.UsageTime;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Households;

internal static class HouseholdEndpoints
{
    public static void MapHouseholds(this IEndpointRouteBuilder identity)
    {
        var group = identity.MapGroup("/household");

        group.MapGet("", async (ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                current.UserId is { } userId ? TypedResults.Ok(await households.GetAsync(userId, ct)) : IdentityProblems.Unauthenticated())
            .ForAccounts().Produces<HouseholdsResponse>();

        // What the account can give, by what each module says is theirs.
        group.MapGet("/things", async (ICurrentUser current, HouseholdThings things, CancellationToken ct) =>
                current.UserId is { } userId ? TypedResults.Ok(await things.ListAsync(userId, ct)) : IdentityProblems.Unauthenticated())
            .ForAccounts().Produces<IReadOnlyList<HouseholdModuleResponse>>();

        group.MapPost("", async (
                HouseholdNameRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                Household.NormalizeName(request?.Name) is { Value: { } name }
                    ? await BodyAsync(current, households, id => households.CreateAsync(id, name, ClientInfo.From(http), ct), ct)
                    : HouseholdProblems.InvalidName())
            .ForAccounts().RequireIdempotency<IdentityDbContext>()
            .Produces<HouseholdResponse>().ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status409Conflict);

        // This one and the one of a person ask for the confirmation only when they give more than before, so the service asks for it.
        group.MapPut("/shares", (
                HouseholdSharesRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                BodyAsync(current, households, id => households.SetSharesAsync(id, request?.Shares, Confirmed(http), ClientInfo.From(http), ct), ct))
            .ForAccounts().Changes();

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
        group.MapPost("/invites", async (
                HouseholdInviteRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
            {
                if (current.UserId is not { } userId)
                {
                    return IdentityProblems.Unauthenticated();
                }

                http.Response.Headers.CacheControl = "no-store";
                var (status, invite) = await households.InviteAsync(
                    userId, request ?? new HouseholdInviteRequest(null, null), ClientInfo.From(http), ct);
                return status == HouseholdStatus.Done ? TypedResults.Ok(invite) : HouseholdProblems.For(status);
            })
            .Confirmed(StepUpActions.HouseholdInvite)
            .Produces<HouseholdInviteCreatedResponse>().ProducesProblem(StatusCodes.Status400BadRequest)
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

        group.MapPost("/invites/accept", async (
                HouseholdTokenRequest? request, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
            {
                if (current.UserId is not { } userId)
                {
                    return IdentityProblems.Unauthenticated();
                }

                var (status, joined) = await households.AcceptAsync(userId, request?.Token, ClientInfo.From(http), ct);
                return status == HouseholdStatus.Done
                    ? TypedResults.Ok((await households.GetAsync(userId, ct)).Others.SingleOrDefault(h => h.Id == joined))
                    : HouseholdProblems.For(status);
            })
            .ForAccounts(RateLimitPolicies.HouseholdInvite).RequireIdempotency<IdentityDbContext>()
            .Produces<HouseholdResponse>().ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status410Gone);

        group.MapAcceptNew();

        group.MapPut("/members/{userId:guid}", (
                Guid userId, HouseholdMemberRequest? request, HttpContext http, ICurrentUser current, HouseholdService households,
                CancellationToken ct) =>
                BodyAsync(
                    current, households,
                    id => households.ChangeMemberAsync(
                        id, userId, request ?? new HouseholdMemberRequest(), Confirmed(http), ClientInfo.From(http), ct),
                    ct))
            .ForAccounts().Changes();

        // Only reading, and only for the head: for anybody else the person is unknown.
        group.MapGet("/members/{userId:guid}/usage", MemberUsageEndpoints.UsageAsync)
            .ForAccounts().Produces<FamilyTime>().ProducesProblem(StatusCodes.Status404NotFound);

        group.MapGet("/members/{userId:guid}/activity", MemberUsageEndpoints.ActivityAsync)
            .ForAccounts().Produces<AuditPage>()
            .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status404NotFound);

        // One touch, with no confirmation while the person is still in.
        group.MapPost("/members/{userId:guid}/extend", (
                Guid userId, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                BodyAsync(current, households, id => households.ExtendAsync(id, userId, Confirmed(http), ClientInfo.From(http), ct), ct))
            .ForAccounts().Changes();

        // Taking away asks for nothing: pausing, removing and leaving. Giving back does.
        group.MapPost("/members/{userId:guid}/pause", (
                Guid userId, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.PauseAsync(id, userId, paused: true, ClientInfo.From(http), ct)))
            .ForAccounts().Writes().ProducesProblem(StatusCodes.Status409Conflict);

        group.MapPost("/members/{userId:guid}/resume", (
                Guid userId, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.PauseAsync(id, userId, paused: false, ClientInfo.From(http), ct)))
            .Confirmed(StepUpActions.HouseholdManage).Writes().ProducesProblem(StatusCodes.Status409Conflict);

        group.MapPost("/members/{userId:guid}/remove", (
                Guid userId, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, id => households.RemoveMemberAsync(id, userId, ClientInfo.From(http), ct)))
            .ForAccounts().Writes().ProducesProblem(StatusCodes.Status409Conflict);

        group.MapPost("/{id:guid}/leave", (
                Guid id, HttpContext http, ICurrentUser current, HouseholdService households, CancellationToken ct) =>
                EmptyAsync(current, userId => households.LeaveAsync(userId, id, ClientInfo.From(http), ct)))
            .ForAccounts().Writes().ProducesProblem(StatusCodes.Status409Conflict);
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

    /// <summary>Answers with the household of the holder as it is after the change.</summary>
    private static void Changes(this RouteHandlerBuilder route) =>
        route.RequireIdempotency<IdentityDbContext>()
            .Produces<HouseholdResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);

    /// <summary>The same check of the routes that always ask for the confirmation, for the ones that depend on the change.</summary>
    private static Func<Task<bool>> Confirmed(HttpContext http) => async () =>
        (await http.RequestServices.GetRequiredService<IAuthorizationService>()
            .AuthorizeAsync(http.User, StepUp.Policy(StepUpActions.HouseholdManage))).Succeeded;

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
            ? TypedResults.Ok((await households.GetAsync(userId, ct)).Own)
            : HouseholdProblems.For(status);
    }
}
