using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Devices.Features.RevokeAgent;

internal sealed record RevokeAgentRequest(string? Reason);

/// <param name="OwnOnly">Só vale para o PC que <paramref name="UserId"/> pareou; o de outra conta responde como inexistente.</param>
internal sealed record RevokeAgentCommand(Guid UserId, Guid AgentId, string? Reason, ClientInfo Client, bool OwnOnly = false);

internal sealed record RevokeAgentResponse(Guid Id, bool Revoked);

internal sealed class RevokeAgentHandler(
    DevicesDbContext db,
    IEventBus events,
    IDeviceTokenCache cache,
    PairingAuditWriter audit,
    TimeProvider time,
    RevokedAgentCloser connections,
    PcMemberAccessEnder members)
{
    /// <summary><c>false</c> quando o agente não existe para quem pede. Revogar de novo um revogado é sucesso e não repete evento nem auditoria.</summary>
    public async Task<bool> HandleAsync(RevokeAgentCommand command, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);

        var agent = await db.Agents.SingleOrDefaultAsync(a => a.Id == command.AgentId, cancellationToken);
        if (agent is null || (command.OwnOnly && agent.PairedBy != command.UserId))
        {
            return false;
        }

        if (!agent.IsRevoked)
        {
            // While the connection is up for sure: once this is saved the event may close it at any moment. If the removal then fails, the
            // app of the member only opens its channel again.
            await members.EndForPcAsync(agent.Id, agent.Slug, agent.PairedBy);
        }

        var now = time.GetUtcNow();
        if (agent.Revoke(now, command.UserId, command.Reason))
        {
            audit.Add(PairingEvents.AgentRevoked, command.Client, agentId: agent.Id, userId: command.UserId);
            await events.PublishAsync(new AgentRevoked(IdGenerator.NewId(), now, agent.Id, agent.Slug), cancellationToken);
            try
            {
                await db.SaveChangesAsync(cancellationToken);
            }
            catch (DbUpdateConcurrencyException)
            {
                // Outra revogação ganhou: a mudança da entidade, auditoria e outbox desta tentativa foram revertidas.
                db.ChangeTracker.Clear();
            }
        }

        // Também direto, sem esperar o despachante: o token não pode sobreviver nem aos poucos segundos da entrega.
        cache.Invalidate(agent.Id);
        // De novo, agora que ninguém mais alcança o PC: o que quem o recebeu abriu nele entre a primeira vez e a gravação.
        await members.EndForPcAsync(agent.Id, agent.Slug, agent.PairedBy);
        // O canal principal e o do serviço de presença caem na hora, mesmo que quem pediu já tenha desistido.
        await connections.CloseAsync(agent.Slug);
        return true;
    }
}

internal static class RevokeAgentEndpoint
{
    // Revogar é ação protetora (tira poder do agente): só pede login, sem passkey.
    public static void MapRevokeAgent(this IEndpointRouteBuilder group) =>
        group.MapPost("/agents/{id:guid}/revoke", HandleAsync).RequireAuthorization()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<DevicesDbContext>()
            .Produces<RevokeAgentResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    /// <summary>A conta remove um PC que ela mesma pareou, sem depender do administrador. Também sem passkey, pelo mesmo motivo.</summary>
    public static void MapRevokeOwnAgent(this IEndpointRouteBuilder group) =>
        group.MapPost("/agents/{id:guid}/revoke-own", HandleOwnAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<DevicesDbContext>()
            .Produces<RevokeAgentResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static Task<IResult> HandleAsync(
        Guid id,
        ICurrentUser current,
        HttpContext http,
        RevokeAgentRequest? request,
        RevokeAgentHandler handler,
        CancellationToken cancellationToken) =>
        RevokeAsync(id, current, http, request, handler, ownOnly: false, cancellationToken);

    private static Task<IResult> HandleOwnAsync(
        Guid id,
        ICurrentUser current,
        HttpContext http,
        RevokeAgentRequest? request,
        RevokeAgentHandler handler,
        CancellationToken cancellationToken) =>
        RevokeAsync(id, current, http, request, handler, ownOnly: true, cancellationToken);

    private static async Task<IResult> RevokeAsync(
        Guid id,
        ICurrentUser current,
        HttpContext http,
        RevokeAgentRequest? request,
        RevokeAgentHandler handler,
        bool ownOnly,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        var reason = request?.Reason?.Trim();
        if (reason is { Length: > Agent.ReasonMax })
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["reason"] = [$"O motivo deve ter no máximo {Agent.ReasonMax} caracteres."],
            });
        }

        return await handler.HandleAsync(new RevokeAgentCommand(userId, id, reason, ClientInfo.From(http), ownOnly), cancellationToken)
            ? TypedResults.Ok(new RevokeAgentResponse(id, true))
            : TypedResults.NotFound();
    }
}
