using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Hosting;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.RemoteCare;

/// <param name="HelperId">The connected PC that sends the packet on its own local network.</param>
internal sealed record AgentWakeRequest(Guid? HelperId);

/// <param name="Mac"><c>null</c> while the PC has not told an address that wakes it.</param>
internal sealed record AgentWakeAddressResponse(string? Mac);

internal sealed record AgentWakeCommand(Guid UserId, Guid AgentId, Guid HelperId, ClientInfo Client);

/// <summary>
/// Wakes a PC that is off by asking another connected PC of the same account to send it the wake packet (ADR 0027). Administrator
/// only. The stored address goes to that PC, never to this response, the audit trail or the log.
/// </summary>
internal sealed class AgentWakeHandler(
    RemoteCareResolver resolver,
    IAgentGateway gateway,
    IAgentPresenceReader presence,
    PairingAuditWriter audit,
    DevicesDbContext db,
    IHostApplicationLifetime lifetime)
{
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(10);

    public async Task<IResult> HandleAsync(AgentWakeCommand command, CancellationToken cancellationToken)
    {
        var agents = await db.Agents.AsNoTracking()
            .Where(a => (a.Id == command.AgentId || a.Id == command.HelperId) && a.RevokedAt == null)
            .Select(a => new { a.Id, a.Slug, a.PairedBy, a.WakeMac })
            .ToListAsync(cancellationToken);
        var target = agents.SingleOrDefault(a => a.Id == command.AgentId);
        var helper = agents.SingleOrDefault(a => a.Id == command.HelperId);
        if (target is null || helper is null)
        {
            return TypedResults.NotFound();
        }

        if (target.PairedBy != helper.PairedBy)
        {
            return RemoteCareProblems.WakeOtherAccount();
        }

        if (presence.Get(target.Slug) is { Connected: true })
        {
            return RemoteCareProblems.AlreadyOnline();
        }

        if (target.WakeMac is not { } mac)
        {
            return RemoteCareProblems.WakeAddressMissing();
        }

        var sender = await resolver.ResolveAsync(helper.Id, RemoteCareDefaults.WakeCapability, cancellationToken);
        if (!sender.IsReady)
        {
            return sender.Failure!;
        }

        // From here on an app that disconnects does not interrupt: the packet leaves anyway, and the trail must say who asked.
        var reply = await gateway.RequestAsync(
            sender.Slug,
            new OutboundMessage(AgentMessageTypes.NetWakeV1, RemoteCareDefaults.WakeBody(mac)),
            RequestTimeout,
            lifetime.ApplicationStopping);
        if (reply.IsFailure)
        {
            // Without an answer in time the packet may have left; in the other failures nothing was sent.
            if (reply.Error.Code == AgentErrors.TimeoutCode)
            {
                await AuditAsync(PairingEvents.PcWakeFailed, command);
            }

            return RemoteCareProblems.FromGateway(reply.Error);
        }

        await AuditAsync(reply.Value.Ok ? PairingEvents.PcWake : PairingEvents.PcWakeFailed, command);

        // "Ok" means the packet left: there is no way to know whether the PC woke up until its agent connects.
        return reply.Value.Ok ? TypedResults.NoContent() : RemoteCareProblems.CommandFailed(reply.Value.Error?.Code);
    }

    private Task<int> AuditAsync(string eventName, AgentWakeCommand command)
    {
        audit.Add(eventName, command.Client, agentId: command.AgentId, userId: command.UserId);
        return db.SaveChangesAsync(CancellationToken.None);
    }
}

internal static class AgentWakeEndpoint
{
    public static void MapAgentWake(this IEndpointRouteBuilder group) =>
        group.MapPost("/agents/{id:guid}/wake", HandleAsync)
            .RequireAuthorization(UniOverAuth.OwnerPolicy)
            .RequireRateLimiting(RateLimitPolicies.PcWake)
            .RequireIdempotency<DevicesDbContext>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    /// <summary>
    /// The address of one PC, for the app of the administrator who paired it: with it the phone sends the packet on its own network
    /// when no other PC is connected. The PC of another account answers as one that does not exist.
    /// </summary>
    public static void MapAgentWakeAddress(this IEndpointRouteBuilder group) =>
        group.MapGet("/agents/{id:guid}/wake", ReadAddressAsync)
            .RequireAuthorization(UniOverAuth.OwnerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            // Only the app reads it: it is not part of the published contract.
            .ExcludeFromDescription();

    private static async Task<IResult> ReadAddressAsync(
        Guid id, ICurrentUser current, HttpContext http, DevicesDbContext db, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var address = await db.Agents.AsNoTracking()
            .Where(a => a.Id == id && a.PairedBy == userId && a.RevokedAt == null)
            .Select(a => new AgentWakeAddressResponse(a.WakeMac))
            .SingleOrDefaultAsync(cancellationToken);
        http.Response.Headers.CacheControl = "no-store";
        return address is null ? TypedResults.NotFound() : TypedResults.Ok(address);
    }

    private static async Task<IResult> HandleAsync(
        Guid id,
        ICurrentUser current,
        HttpContext http,
        AgentWakeRequest? request,
        AgentWakeHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (request?.HelperId is not { } helperId || helperId == id)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["helperId"] = ["Escolha outro computador, ligado, para mandar o pedido."],
            });
        }

        return await handler.HandleAsync(new AgentWakeCommand(userId, id, helperId, ClientInfo.From(http)), cancellationToken);
    }
}
