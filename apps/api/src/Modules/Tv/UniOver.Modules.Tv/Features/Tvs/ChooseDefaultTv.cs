using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>The TV this account opens on. It changes nothing for any other account.</summary>
internal sealed class ChooseDefaultTvHandler(TvDbContext db, TvSelectionService selection)
{
    /// <returns>False when the account does not see that TV, whether or not it exists.</returns>
    public async Task<bool> HandleAsync(Guid userId, Guid tvId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // The same queue as removing a member and deleting a TV, so that neither leaves a choice of what was just taken away.
        await TvMembershipLedger.LockAsync(db, cancellationToken);
        if (await selection.ResolveAsync(userId, tvId, cancellationToken) is null)
        {
            return false;
        }

        if (await db.TvAccountDefaults.SingleOrDefaultAsync(d => d.UserId == userId, cancellationToken) is { } choice)
        {
            choice.ChangeTo(tvId);
        }
        else
        {
            db.TvAccountDefaults.Add(TvAccountDefault.Create(userId, tvId));
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return true;
    }
}

internal static class ChooseDefaultTvEndpoint
{
    /// <summary>Any account with the TV module, for a TV it owns or was given. A preference of its own: no confirmation.</summary>
    public static void MapChooseDefaultTv(this IEndpointRouteBuilder group) =>
        group.MapPut("/tvs/{id:guid}/default", HandleAsync).RequireAuthorization(TvAuth.Module).ServeWhoOnlyReceives()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(Guid id, ICurrentUser current, ChooseDefaultTvHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId) return TvProblems.Unauthenticated();
        return await handler.HandleAsync(userId, id, cancellationToken) ? TypedResults.NoContent() : TypedResults.NotFound();
    }
}
