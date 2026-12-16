using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.ApprovePairing;
using UniOver.Modules.Devices.Features.ConnectSessions;
using UniOver.Modules.Devices.Features.RevokeAgent;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.ConnectByCode;

internal sealed record ConnectByCodeRequest(string? UserCode);

/// <summary>
/// A leitura do QR com a conta aberta conecta sem confirmação, mas só quando há prova de que a pessoa está instalando um
/// computador ali: uma instalação aberta por ela na página de conectar, o computador e o celular, todos na mesma rede. Um QR é um
/// endereço como outro qualquer; o que chegou por mensagem, de um computador de outro lugar, cai na confirmação de sempre.
/// </summary>
internal static class ConnectByCodeEndpoints
{
    public static void MapConnectByCode(this IEndpointRouteBuilder group)
    {
        group.MapPost("/pairing/connect", ConnectAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Pairing)
            .Produces<ApprovePairingResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapPost("/connect/undo/{agentId:guid}", UndoAsync)
            .RequireAuthorization(PairingPolicies.ApproveOwnPermissionOnly)
            .RequireRateLimiting(RateLimitPolicies.Connect)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static async Task<IResult> ConnectAsync(
        ICurrentUser current, ClaimsPrincipal principal, HttpContext http, ConnectByCodeRequest? request, DevicesDbContext db,
        ConnectSessionStore sessions, ApprovePairingHandler handler, IAccessGrants grants, TimeProvider time,
        IOptions<DevicesModuleOptions> options, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        var code = UserCode.Normalize(request?.UserCode);
        if (code is null || await db.Pairings.AsNoTracking().SingleOrDefaultAsync(p => p.UserCode == code, cancellationToken) is not { } pairing)
        {
            return PairingProblems.NotFound();
        }

        // Reler o mesmo QR (ou repetir o pedido que ficou sem resposta) mostra o computador já conectado, sem repetir nada.
        if (pairing.ApprovedBy == userId
            && await db.Agents.AsNoTracking().SingleOrDefaultAsync(a => a.Id == pairing.AgentId && a.RevokedAt == null, cancellationToken) is { } own)
        {
            return TypedResults.Ok(new ApprovePairingResponse(own.Id, own.Slug, own.Name, own.Platform));
        }

        if (!pairing.IsOpenAt(time.GetUtcNow()))
        {
            return PairingProblems.NotFound();
        }

        var client = ClientInfo.From(http);
        var computerIp = await sessions.ComputerIpAsync(pairing.Id, cancellationToken);
        if (!options.Value.Pairing.ConnectOnScan
            || !ConnectSession.SameNetwork(computerIp, client.Ip)
            || (await sessions.NearbyAsync(userId, computerIp, cancellationToken)).Count == 0)
        {
            return PairingProblems.ConfirmationRequired();
        }

        var hasTv = await grants.HasAsync(userId, AccessPermissions.TvModule, cancellationToken);
        return ApprovePairingEndpoint.Respond(await handler.HandleAsync(
            new ApprovePairingCommand(
                userId, code, null, null, [], client, OwnTvOnly: ConnectSessionEndpoints.IsGuest(principal), CreateTv: hasTv),
            cancellationToken));
    }

    /// <summary>Desfaz a conexão que a própria pessoa acabou de fazer; depois do prazo, só pela tela de Dispositivos.</summary>
    private static async Task<IResult> UndoAsync(
        Guid agentId, ICurrentUser current, HttpContext http, DevicesDbContext db, RevokeAgentHandler handler, TimeProvider time,
        IOptions<DevicesModuleOptions> options, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return PairingProblems.Unauthenticated();
        }

        var since = time.GetUtcNow() - options.Value.Pairing.UndoWindow;
        if (!await db.Agents.AnyAsync(a => a.Id == agentId && a.PairedBy == userId && a.CreatedAt >= since, cancellationToken))
        {
            return PairingProblems.NotFound();
        }

        await handler.HandleAsync(new RevokeAgentCommand(userId, agentId, "undone", ClientInfo.From(http)), cancellationToken);
        return TypedResults.NoContent();
    }
}
