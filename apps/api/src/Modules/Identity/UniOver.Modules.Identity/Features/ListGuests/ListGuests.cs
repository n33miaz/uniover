using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Features.ListGuests;

/// <summary>
/// Um convidado como o dono o vê. <c>DisabledAt</c> preenchido = acesso revogado; <c>PausedAt</c> = pausado pelo dono (reversível). <c>Permissions</c> são as permissões em
/// vigor, na ordem do catálogo (nunca o texto: ele vive na tela).
/// </summary>
/// <param name="ManagesPeople">Whether the account is an administrator of people. Always sent; optional in the contract so that a
/// client written before the field still matches it.</param>
internal sealed record GuestSummary(
    Guid Id,
    string DisplayName,
    string Email,
    DateTimeOffset CreatedAt,
    DateTimeOffset? DisabledAt,
    DateTimeOffset? PausedAt,
    IReadOnlyList<string> Permissions,
    bool? ManagesPeople = null);

internal sealed class ListGuestsHandler(IdentityDbContext db)
{
    /// <param name="onlyManageable">Leaves the administrators of people out: it is the list of who is one of them.</param>
    public async Task<IReadOnlyList<GuestSummary>> HandleAsync(bool onlyManageable, CancellationToken cancellationToken = default)
    {
        var guests = await db.Users.AsNoTracking()
            .Where(u => u.Role == AccountRoles.Guest && (!onlyManageable || u.PeopleManagerSince == null))
            .OrderBy(u => u.CreatedAt)
            .Select(u => new { u.Id, u.DisplayName, u.Email, u.CreatedAt, u.DisabledAt, u.PausedAt, u.PeopleManagerSince })
            .ToListAsync(cancellationToken);

        var ids = guests.Select(g => g.Id).ToList();
        var grants = (await db.UserGrants.AsNoTracking()
                .Where(g => ids.Contains(g.UserId))
                .Select(g => new { g.UserId, g.Permission })
                .ToListAsync(cancellationToken))
            .ToLookup(g => g.UserId, g => g.Permission);

        return [.. guests.Select(g => new GuestSummary(
            g.Id, g.DisplayName, g.Email, g.CreatedAt, g.DisabledAt, g.PausedAt, PermissionRules.Effective(grants[g.Id]),
            g.PeopleManagerSince is not null))];
    }
}

internal static class ListGuestsEndpoint
{
    public static void MapListGuests(this IEndpointRouteBuilder group) =>
        group.MapGet("/guests", HandleAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .Produces<IReadOnlyList<GuestSummary>>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

    private static async Task<IResult> HandleAsync(
        ClaimsPrincipal principal, ListGuestsHandler handler, CancellationToken cancellationToken) =>
        TypedResults.Ok(await handler.HandleAsync(AccountRoles.Of(principal) != AccountRoles.Owner, cancellationToken));
}
