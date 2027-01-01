using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.PasswordRecovery;

/// <summary><c>sent</c>, <c>disabled</c>, <c>refused</c> or <c>unreachable</c>: nothing else about the send leaves the server.</summary>
internal sealed record TestRecoveryEmailResponse(string Result);

/// <summary>Sends one test message to the address of the account that asks. The caller chooses neither the address nor the text.</summary>
internal sealed class TestRecoveryEmailHandler(IdentityDbContext db, IRecoveryEmailSender sender)
{
    public async Task<RecoveryEmailResult?> HandleAsync(Guid userId, CancellationToken cancellationToken)
    {
        var email = await db.Users.AsNoTracking()
            .Where(u => u.Id == userId).Select(u => u.Email).SingleOrDefaultAsync(cancellationToken);
        return email is null ? null : await sender.SendTestAsync(email, cancellationToken);
    }
}

internal static class TestRecoveryEmailEndpoint
{
    /// <summary>The public GET of this path reads the switch; this POST, for the owner only, proves that a message leaves.</summary>
    public static void MapTestRecoveryEmail(this IEndpointRouteBuilder group) =>
        group.MapPost("/auth/password/recovery/availability", HandleAsync)
            .RequireAuthorization(UniOverAuth.OwnerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Login)
            .Produces<TestRecoveryEmailResponse>().ProducesProblem(401).ProducesProblem(403).ProducesProblem(429);

    private static async Task<IResult> HandleAsync(
        ICurrentUser current, TestRecoveryEmailHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId) return IdentityProblems.Unauthenticated();
        return await handler.HandleAsync(userId, cancellationToken) switch
        {
            RecoveryEmailResult.Sent => TypedResults.Ok(new TestRecoveryEmailResponse("sent")),
            RecoveryEmailResult.Disabled => TypedResults.Ok(new TestRecoveryEmailResponse("disabled")),
            RecoveryEmailResult.Refused => TypedResults.Ok(new TestRecoveryEmailResponse("refused")),
            RecoveryEmailResult.Unreachable => TypedResults.Ok(new TestRecoveryEmailResponse("unreachable")),
            _ => IdentityProblems.Unauthenticated(),
        };
    }
}
