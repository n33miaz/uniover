using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.Logout;

internal static class LogoutEndpoint
{
    public static void MapLogout(this IEndpointRouteBuilder group) =>
        group.MapPost("/auth/logout", HandleAsync).RequireAuthorization(IdentityAuth.AccountSessionPolicy)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized);

    private static async Task<IResult> HandleAsync(
        HttpContext http,
        ICurrentUser current,
        LogoutHandler handler,
        AuthCookieWriter cookies,
        SessionEndLog ends,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId || current.SessionId is not { } sessionId)
        {
            return IdentityProblems.Unauthenticated();
        }

        var client = ClientInfo.From(http);
        await handler.HandleAsync(new LogoutCommand(userId, sessionId, client), cancellationToken);
        ends.Write(RevokeReasons.Logout, client);

        cookies.DeleteRefresh(http.Response);
        cookies.DeleteStream(http.Response);
        return TypedResults.NoContent();
    }
}
