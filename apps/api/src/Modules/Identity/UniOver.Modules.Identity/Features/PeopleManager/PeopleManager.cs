using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.PeopleManager;

internal enum PeopleManagerStatus
{
    Done,
    NotFound,

    /// <summary>The access of the account is revoked or paused: there is nobody to trust with the others.</summary>
    Blocked,
}

/// <summary>Makes an account an administrator of people, or takes it back. Only the owner gets here (policy of the route).</summary>
internal sealed class PeopleManagerChangeHandler(IdentityDbContext db, LoginAuditWriter audit, AccessGrantsService grants, TimeProvider time)
{
    public async Task<PeopleManagerStatus> HandleAsync(
        Guid ownerId, Guid accountId, bool manages, ClientInfo client, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var account = await AccountSessions.LockAccountAsync(db, accountId, cancellationToken);
        if (account is null || account.Role != AccountRoles.Guest)
        {
            return PeopleManagerStatus.NotFound;
        }

        if (manages && account.IsBlocked)
        {
            return PeopleManagerStatus.Blocked;
        }

        if (account.IsPeopleManager != manages)
        {
            var now = time.GetUtcNow();
            if (manages)
            {
                account.MakePeopleManager(now);
            }
            else
            {
                account.RemovePeopleManager();

                // The links they still have around stop working too; the acceptance checks it again.
                await db.GuestInvites
                    .Where(i => i.CreatedBy == accountId && i.UsedAt == null && i.RevokedAt == null)
                    .ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, now), cancellationToken);
            }

            audit.Add(
                ownerId, manages ? AuditEvents.PeopleManagerGranted : AuditEvents.PeopleManagerRemoved, client, accountId.ToString("N"));
            await db.SaveChangesAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        grants.Invalidate(accountId);
        return PeopleManagerStatus.Done;
    }
}

internal static class PeopleManagerEndpoints
{
    public static void MapPeopleManager(this IEndpointRouteBuilder group)
    {
        Map(group.MapPost("/guests/{id:guid}/people-manager", (
            Guid id, HttpContext http, ICurrentUser current, PeopleManagerChangeHandler handler, CancellationToken cancellationToken) =>
            HandleAsync(id, true, http, current, handler, cancellationToken)));
        Map(group.MapDelete("/guests/{id:guid}/people-manager", (
            Guid id, HttpContext http, ICurrentUser current, PeopleManagerChangeHandler handler, CancellationToken cancellationToken) =>
            HandleAsync(id, false, http, current, handler, cancellationToken)));
    }

    private static void Map(RouteHandlerBuilder route) =>
        route
            .RequireAuthorization(StepUp.Policy(StepUpActions.PeopleManagerChange))
            .RequireRateLimiting(RateLimitPolicies.Login)
            .RequireIdempotency<IdentityDbContext>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        Guid id, bool manages, HttpContext http, ICurrentUser current, PeopleManagerChangeHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } userId
            ? IdentityProblems.Unauthenticated()
            : await handler.HandleAsync(userId, id, manages, ClientInfo.From(http), cancellationToken) switch
            {
                PeopleManagerStatus.Done => TypedResults.NoContent(),
                PeopleManagerStatus.Blocked => IdentityProblems.PersonBlocked(),
                _ => TypedResults.NotFound(),
            };
}
