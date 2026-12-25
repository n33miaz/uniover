using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.PauseGuest;

internal enum PauseGuestStatus
{
    Done,
    NotFound,

    /// <summary>A conta já foi revogada: não há o que pausar nem retomar.</summary>
    Revoked,

    /// <summary>The account is not for who asks (see <see cref="PersonAccess.Protected"/>).</summary>
    Protected,
}

/// <summary>
/// Pausa ou retoma a conta de um convidado. A pausa é reversível: não apaga nada, mas derruba as sessões e bloqueia
/// entrada, renovação, TV e permissões até alguém retomar. Só o dono e quem administra pessoas chegam aqui (política da rota).
/// </summary>
internal sealed class PauseGuestHandler(
    IdentityDbContext db, LoginAuditWriter audit, GuestAccountStatus status, AccessGrantsService grants, TimeProvider time,
    UserAccessNotifier? access = null)
{
    public async Task<PauseGuestStatus> PauseAsync(Guid ownerId, Guid guestId, ClientInfo client, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(client);

        // A conferência do alvo impede pausar o dono, mesmo com um id certo.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var guest = await AccountSessions.LockAccountAsync(db, guestId, cancellationToken);
        if (Refusal(await PeopleAuthority.CheckAsync(db, ownerId, guest, cancellationToken)) is { } refused)
        {
            return refused;
        }

        if (guest!.IsDisabled)
        {
            return PauseGuestStatus.Revoked;
        }

        var now = time.GetUtcNow();
        var wasPaused = guest.IsPaused;
        guest.Pause(now);
        await db.SaveChangesAsync(cancellationToken);

        // Repetir a pausa também limpa o que sobrou (uma sessão aberta no meio do caminho): é idempotente.
        await AccountSessions.EndAllAsync(db, guestId, RevokeReasons.GuestPaused, now, cancellationToken);

        if (!wasPaused)
        {
            audit.Add(ownerId, AuditEvents.GuestPaused, client, guestId.ToString("N"));
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        status.MarkRevoked(guestId);
        grants.Invalidate(guestId);
        if (access is not null)
        {
            await access.NotifyAsync(new UserAccessChange(guestId, UserAccessChangeKind.AccountDisabled));
        }

        return PauseGuestStatus.Done;
    }

    public async Task<PauseGuestStatus> ResumeAsync(Guid ownerId, Guid guestId, ClientInfo client, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(client);

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var guest = await AccountSessions.LockAccountAsync(db, guestId, cancellationToken);
        if (Refusal(await PeopleAuthority.CheckAsync(db, ownerId, guest, cancellationToken)) is { } refused)
        {
            return refused;
        }

        if (guest!.IsDisabled)
        {
            return PauseGuestStatus.Revoked;
        }

        if (guest.IsPaused)
        {
            guest.Resume();
            audit.Add(ownerId, AuditEvents.GuestResumed, client, guestId.ToString("N"));
            await db.SaveChangesAsync(cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);

        // As sessões derrubadas na pausa não voltam: a pessoa entra de novo com a senha. Só o cache esquece a pausa.
        status.Forget(guestId);
        grants.Invalidate(guestId);
        return PauseGuestStatus.Done;
    }

    private static PauseGuestStatus? Refusal(PersonAccess access) => access switch
    {
        PersonAccess.Allowed => null,
        PersonAccess.Protected => PauseGuestStatus.Protected,
        _ => PauseGuestStatus.NotFound,
    };
}

internal static class PauseGuestEndpoint
{
    public static void MapPauseGuest(this IEndpointRouteBuilder group)
    {
        group.MapPost("/guests/{id:guid}/pause", PauseAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<IdentityDbContext>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapPost("/guests/{id:guid}/resume", ResumeAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<IdentityDbContext>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static async Task<IResult> PauseAsync(
        Guid id, HttpContext http, ICurrentUser current, PauseGuestHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } userId
            ? IdentityProblems.Unauthenticated()
            : Map(await handler.PauseAsync(userId, id, ClientInfo.From(http), cancellationToken));

    private static async Task<IResult> ResumeAsync(
        Guid id, HttpContext http, ICurrentUser current, PauseGuestHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } userId
            ? IdentityProblems.Unauthenticated()
            : Map(await handler.ResumeAsync(userId, id, ClientInfo.From(http), cancellationToken));

    private static IResult Map(PauseGuestStatus status) => status switch
    {
        PauseGuestStatus.Done => TypedResults.NoContent(),
        PauseGuestStatus.Revoked => IdentityProblems.GuestRevoked(),
        PauseGuestStatus.Protected => IdentityProblems.PersonProtected(),
        _ => TypedResults.NotFound(),
    };
}
