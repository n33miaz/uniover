using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>The credential in clear text: it leaves once, in this answer, and the database keeps only the hash.</summary>
internal sealed record PrelogonCredentialResponse(string Credential);

/// <summary>
/// Creates the credential of the network component (ADR 0046). The agent of that PC asks for it with its own token, which a program of
/// whoever uses the PC can read, unlike the file that keeps the credential. So while a channel has already opened with one, there is no
/// other: the installed one stays until the access ends or the owner removes the PC. One never used is replaced by the next.
/// </summary>
internal static class PrelogonCredentialEndpoint
{
    public const string Route = "/agents/prelogon-credential";
    public const string Policy = "devices:prelogon-credential";

    /// <summary>Only the token of an agent: the route names no PC, which is always the one of the token.</summary>
    public static void ConfigurePolicy(AuthorizationPolicyBuilder policy) =>
        policy.AddAuthenticationSchemes(DeviceAuth.Scheme).RequireAuthenticatedUser();

    public static void MapPrelogonCredential(this IEndpointRouteBuilder group) =>
        group.MapPost(Route, IssueAsync)
            .RequireAuthorization(Policy)
            .RequireRateLimiting(RateLimitPolicies.Pairing)
            .Produces<PrelogonCredentialResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> IssueAsync(
        HttpContext http, DevicesDbContext db, PairingAuditWriter audit, IAccountRoleDirectory accounts, PrelogonAccessEnder ender,
        CancellationToken cancellationToken)
    {
        var agent = Guid.TryParse(http.User.FindFirstValue(DeviceAuth.KeyClaim), out var key)
            ? await db.Agents.SingleOrDefaultAsync(a => a.Id == key, cancellationToken)
            : null;
        if (agent is null || agent.IsRevoked || !await HasAccountAsync(cancellationToken))
        {
            return Refused();
        }

        if (agent.PrelogonCredentialHash is not null)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict, title: "Este PC já tem uma credencial da tela de entrada em uso.");
        }

        var (credential, hash) = DeviceSecrets.NewPrelogonCredential();
        agent.IssuePrelogonCredential(hash);
        audit.Add(PairingEvents.PrelogonTokenIssued, ClientInfo.From(http), agentId: agent.Id);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            // The revocation of the agent won, or a channel opened with the one issued before.
            return Refused();
        }

        // The account may have been blocked between the check and the write.
        if (!await HasAccountAsync(CancellationToken.None))
        {
            await ender.EndAsync(agent.Slug, CancellationToken.None);
            return Refused();
        }

        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(new PrelogonCredentialResponse(credential));

        // The account that paired the PC is the only one that uses this access: blocked, or without the module, the PC gets no credential.
        Task<bool> HasAccountAsync(CancellationToken token) =>
            accounts.KeepsModuleAsync(agent!.PairedBy, AccessPermissions.PcModule, token);
    }

    private static IResult Refused() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden, title: "Este agente não pode receber a credencial da tela de entrada.");
}
