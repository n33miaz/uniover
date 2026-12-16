using System.Security.Claims;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.ApprovePairing;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.ConnectSessions;

internal sealed record ConnectSessionResponse(Guid Id, DateTimeOffset ExpiresAt);

internal sealed record ConnectTicketResponse(string Ticket, [property: JsonNumberHandling(JsonNumberHandling.Strict)] int ExpiresIn);

internal sealed record ConnectedComputer(Guid Id, string Name);

/// <param name="Status"><c>waiting</c>, <c>connected</c> (com o computador) ou <c>expired</c>.</param>
internal sealed record ConnectStatusResponse(string Status, ConnectedComputer? Computer = null);

internal sealed record ClaimPairingRequest(Guid? PairingId, string? DeviceCode, string? Ticket);

/// <summary>
/// A página <c>/conectar</c> com a conta aberta e o instalador do mesmo computador se encontram aqui. A página abre uma
/// instalação e pede um bilhete curto, de uso único; entrega-o ao programa pelo endereço local do próprio computador; e o programa
/// o gasta junto do segredo do pareamento dele. Nenhum dos dois lados consegue ligar o computador sozinho.
/// </summary>
internal static class ConnectSessionEndpoints
{
    public static void MapConnectSessions(this IEndpointRouteBuilder group)
    {
        group.MapPost("/connect/sessions", CreateAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Connect)
            .Produces<ConnectSessionResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapPost("/connect/sessions/{id:guid}/ticket", TicketAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Connect)
            .Produces<ConnectTicketResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapGet("/connect/sessions/{id:guid}", StatusAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Connect)
            .Produces<ConnectStatusResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        // Anônima como a consulta: o programa ainda não tem token. Só vale com os dois segredos, o do pareamento e o bilhete.
        group.MapPost("/pairing/claim", ClaimAsync)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Pairing)
            .Produces<ApprovePairingResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    internal static bool IsGuest(ClaimsPrincipal principal) =>
        string.Equals(AccountRoles.Of(principal), AccountRoles.Guest, StringComparison.Ordinal);

    private static async Task<IResult> CreateAsync(
        ICurrentUser current, ClaimsPrincipal principal, HttpContext http, ConnectSessionStore sessions, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        var session = await sessions.CreateAsync(userId, IsGuest(principal), ClientInfo.From(http).Ip, cancellationToken);
        return TypedResults.Ok(new ConnectSessionResponse(session.Id, session.ExpiresAt));
    }

    private static async Task<IResult> TicketAsync(
        Guid id, ICurrentUser current, HttpContext http, ConnectSessionStore sessions,
        IOptions<DevicesModuleOptions> options, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        return await sessions.IssueTicketAsync(id, userId, cancellationToken) is { } ticket
            ? TypedResults.Ok(new ConnectTicketResponse(ticket, options.Value.Pairing.TicketSeconds))
            : PairingProblems.NotFound();
    }

    /// <param name="wait">Segundos que a página aceita esperar pela mudança; a resposta sai na hora em que o computador entra.</param>
    private static async Task<IResult> StatusAsync(
        Guid id, int? wait, ICurrentUser current, HttpContext http, ConnectSessionStore sessions, PairingSignals signals,
        TimeProvider time, IOptions<DevicesModuleOptions> options, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        using var changed = signals.Listen(id);
        var view = await sessions.ReadAsync(id, userId, cancellationToken);
        var limit = options.Value.Pairing.WaitFor(wait);
        if (view is { Expired: false, AgentId: null } && limit > TimeSpan.Zero && await changed.WaitAsync(limit, time, cancellationToken))
        {
            view = await sessions.ReadAsync(id, userId, cancellationToken);
        }

        return view switch
        {
            null => PairingProblems.NotFound(),
            { AgentId: { } agentId } => TypedResults.Ok(
                new ConnectStatusResponse("connected", new ConnectedComputer(agentId, view.AgentName ?? string.Empty))),
            { Expired: true } => TypedResults.Ok(new ConnectStatusResponse("expired")),
            _ => TypedResults.Ok(new ConnectStatusResponse("waiting")),
        };
    }

    private static async Task<IResult> ClaimAsync(
        HttpContext http, ClaimPairingRequest? request, DevicesDbContext db, ConnectSessionStore sessions, ApprovePairingHandler handler,
        IAccessGrants grants, TimeProvider time, CancellationToken cancellationToken)
    {
        // O segredo do pareamento vem antes: quem só tem o bilhete não o gasta.
        var presented = DeviceSecrets.HashDeviceCode(request?.DeviceCode);
        var pairing = request?.PairingId is { } id
            ? await db.Pairings.AsNoTracking().SingleOrDefaultAsync(p => p.Id == id, cancellationToken)
            : null;
        if (presented is null || pairing is null || !DeviceSecrets.Matches(pairing.DeviceCodeHash, presented)
            || !pairing.IsOpenAt(time.GetUtcNow()))
        {
            return PairingProblems.NotFound();
        }

        // A permissão é conferida de novo: a conta pode ter sido pausada depois de a página pedir o bilhete.
        if (await sessions.RedeemTicketAsync(request!.Ticket, cancellationToken) is not { } session)
        {
            return PairingProblems.NotFound();
        }

        var hasTv = await grants.HasAsync(session.UserId, AccessPermissions.TvModule, cancellationToken);
        if (!hasTv && !await grants.HasAsync(session.UserId, AccessPermissions.PcModule, cancellationToken))
        {
            return PairingProblems.NotFound();
        }

        return ApprovePairingEndpoint.Respond(await handler.HandleAsync(
            new ApprovePairingCommand(
                session.UserId, pairing.UserCode, null, null, [], ClientInfo.From(http), OwnTvOnly: session.Guest, CreateTv: hasTv,
                ConnectSessionId: session.Id),
            cancellationToken));
    }
}
