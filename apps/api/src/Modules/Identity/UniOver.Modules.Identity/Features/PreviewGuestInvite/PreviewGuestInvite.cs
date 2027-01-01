using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Features.AcceptGuestInvite;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.PreviewGuestInvite;

internal sealed record PreviewGuestInviteRequest(string? Token);

/// <summary>The invite can be used until <paramref name="ExpiresAt"/>. Nothing about who invited or what it gives.</summary>
internal sealed record GuestInvitePreviewResponse(DateTimeOffset ExpiresAt);

internal sealed class PreviewGuestInviteHandler(IdentityDbContext db, TimeProvider time)
{
    /// <summary>When the invite expires, or null when the acceptance would refuse it. Writes nothing.</summary>
    public async Task<DateTimeOffset?> HandleAsync(string? token, CancellationToken cancellationToken = default)
    {
        var usable = await UsableGuestInvite.FindAsync(db, token, time, cancellationToken);
        return usable is not null && await usable.CreatorMayStillGiveAsync(db, cancellationToken) ? usable.Invite.ExpiresAt : null;
    }
}

internal static class PreviewGuestInviteEndpoint
{
    /// <summary>
    /// Anonymous, like the acceptance: whoever opens the link has no account yet. The secret travels in the body, never in the
    /// address, and both routes share one limit per address, so asking first gives no extra guesses.
    /// </summary>
    public static void MapPreviewGuestInvite(this IEndpointRouteBuilder group) =>
        group.MapPost("/guest-invites/preview", HandleAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.GuestInvite)
            .Produces<GuestInvitePreviewResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status410Gone)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        HttpContext http, PreviewGuestInviteRequest? request, PreviewGuestInviteHandler handler, CancellationToken cancellationToken)
    {
        if (!IdentityProblems.HasClientHeader(http.Request))
        {
            return IdentityProblems.MissingClientHeader();
        }

        http.Response.Headers.CacheControl = "no-store";
        return await handler.HandleAsync(request?.Token, cancellationToken) is { } expiresAt
            ? TypedResults.Ok(new GuestInvitePreviewResponse(expiresAt))
            : IdentityProblems.InviteInvalid();
    }
}
