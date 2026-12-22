using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.StartPairing;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.RenameAgent;

internal sealed record RenameAgentRequest(string? Name);

internal sealed record RenameAgentCommand(Guid UserId, Guid AgentId, string Name, ClientInfo Client);

internal sealed record RenameAgentResponse(Guid Id, string Name);

internal sealed class RenameAgentHandler(DevicesDbContext db, PairingAuditWriter audit, PcTargetCache targets)
{
    /// <summary>O valor da coluna <c>event</c> de <c>pairing_audit</c> para a troca de nome.</summary>
    public const string AuditEvent = "agent_renamed";

    /// <summary>
    /// <c>false</c> quando o PC não existe para quem pede: de outra conta, removido ou desconhecido. O mesmo nome de novo é
    /// sucesso e não repete auditoria.
    /// </summary>
    public async Task<bool> HandleAsync(RenameAgentCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var agent = await db.Agents.SingleOrDefaultAsync(
            a => a.Id == command.AgentId && a.PairedBy == command.UserId && a.RevokedAt == null, cancellationToken);
        if (agent is null)
        {
            return false;
        }

        if (!agent.Rename(command.Name))
        {
            return true;
        }

        audit.Add(AuditEvent, command.Client, agentId: agent.Id, userId: command.UserId);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            // A remoção ganhou a corrida: nada desta tentativa foi gravado.
            db.ChangeTracker.Clear();
            return false;
        }

        targets.Clear();
        return true;
    }
}

internal static class RenameAgentEndpoint
{
    /// <summary>A conta troca o nome de um PC que ela mesma pareou. O nome segue a mesma regra do pareamento.</summary>
    public static void MapRenameOwnAgent(this IEndpointRouteBuilder group) =>
        group.MapPost("/agents/{id:guid}/rename-own", HandleAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<DevicesDbContext>()
            .Produces<RenameAgentResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> HandleAsync(
        Guid id,
        ICurrentUser current,
        HttpContext http,
        RenameAgentRequest? request,
        RenameAgentHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        var name = request?.Name?.Trim();
        if (name is null || !StartPairingValidator.IsValidName(name))
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["name"] = ["Informe um nome válido (letras, números, espaço e . _ ( ) -)."],
            });
        }

        return await handler.HandleAsync(new RenameAgentCommand(userId, id, name, ClientInfo.From(http)), cancellationToken)
            ? TypedResults.Ok(new RenameAgentResponse(id, name))
            : TypedResults.NotFound();
    }
}
