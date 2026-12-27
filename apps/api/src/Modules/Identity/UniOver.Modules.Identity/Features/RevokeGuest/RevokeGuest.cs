using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Households;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.RevokeGuest;

internal sealed class RevokeGuestHandler(
    IdentityDbContext db, LoginAuditWriter audit, GuestAccountStatus status, AccessGrantsService grants, TimeProvider time,
    HouseholdService households,
    UserAccessNotifier? access = null)
{
    /// <summary>
    /// Revoga a conta do convidado e derruba as sessões dele. O JWT de acesso já emitido vale até o prazo curto dele
    /// (10 min); o refresh e o bilhete de stream deixam de sair já. Devolve se quem pediu podia: só <see cref="PersonAccess.Allowed"/> revoga.
    /// </summary>
    public async Task<PersonAccess> HandleAsync(Guid ownerId, Guid guestId, ClientInfo client, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(client);

        // A conferência do alvo impede revogar o dono por aqui, mesmo com um id certo.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var guest = await AccountSessions.LockAccountAsync(db, guestId, cancellationToken);
        if (await PeopleAuthority.CheckAsync(db, ownerId, guest, cancellationToken) is var reach && reach != PersonAccess.Allowed)
        {
            return reach;
        }

        var now = time.GetUtcNow();
        guest!.Disable(now);
        await db.SaveChangesAsync(cancellationToken);

        // Repetir a revogação também limpa o que sobrou (uma sessão aberta no meio do caminho): é idempotente.
        await AccountSessions.EndAllAsync(db, guestId, RevokeReasons.GuestRevoked, now, cancellationToken);

        // The links of an administrator end with the account, and stop counting as pending.
        await PeopleAuthority.WithdrawInvitesAsync(db, guestId, now, cancellationToken);

        await households.RemoveAccountAsync(ownerId, guestId, client, cancellationToken);
        audit.Add(ownerId, AuditEvents.GuestRevoked, client, guestId.ToString("N"));
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // Só depois do commit: a TV passa a recusar o convidado nesta instância na mesma hora, e as permissões dele
        // também deixam de valer (o cache de permissões é esquecido; a leitura seguinte vê a conta revogada).
        status.MarkRevoked(guestId);
        grants.Invalidate(guestId);
        await households.TellAsync();
        if (access is not null)
        {
            await access.NotifyAsync(new UserAccessChange(guestId, UserAccessChangeKind.AccountDisabled));
        }

        return PersonAccess.Allowed;
    }
}

internal static class RevokeGuestEndpoint
{
    public static void MapRevokeGuest(this IEndpointRouteBuilder group) =>
        group.MapPost("/guests/{id:guid}/revoke", HandleAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<IdentityDbContext>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        Guid id, HttpContext http, ICurrentUser current, RevokeGuestHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        return await handler.HandleAsync(userId, id, ClientInfo.From(http), cancellationToken) switch
        {
            PersonAccess.Allowed => TypedResults.NoContent(),
            PersonAccess.Protected => IdentityProblems.PersonProtected(),
            _ => TypedResults.NotFound(),
        };
    }
}
