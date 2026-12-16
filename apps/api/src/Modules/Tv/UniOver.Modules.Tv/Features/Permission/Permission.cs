using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Permission;

/// <summary>Uma TV que ainda precisa do aceite de alguém na tela dela (o aviso "Permitir" do UniOver).</summary>
internal sealed record PermissionPending(Guid TvId, string Name);

internal sealed record PermissionPendingResponse(IReadOnlyList<PermissionPending> Items);

/// <summary>A tela de espera aberta (<c>Active</c>) ou fechada, com o id que o celular sorteou para ela.</summary>
internal sealed record PermissionLeaseRequest(Guid LeaseId, bool Active);

/// <summary><c>Supported</c> é falso quando o agente não conhece o aviso (nada foi enviado); <c>Seconds</c> é quanto o aviso vale.</summary>
internal sealed record PermissionLeaseResponse(bool Supported, int Seconds);

/// <summary>Como terminou o aviso: o corpo da resposta, ou a falha de entrega (só ao abrir a tela).</summary>
internal sealed record PermissionLeaseResult(PermissionLeaseResponse? Response, TvSendOutcome? Failure);

/// <summary>Como terminou o pedido: o agente é antigo demais para entendê-lo, ou o resultado da entrega.</summary>
internal sealed record PermissionRequestResult(bool Unsupported, TvSendOutcome? Outcome);

/// <summary>
/// A permissão do UniOver na TV Samsung. O agente avisa quando a TV deixa de reconhecê-lo e para de tentar (sem pedir de
/// novo em silêncio); aqui a conta de quem usa a TV descobre isso antes de qualquer tela e pode pedir o aviso outra vez,
/// uma só, quando alguém estiver na frente da TV. Só quem vê a TV vê o estado dela (vale a regra de visibilidade das TVs).
/// </summary>
internal sealed class PermissionHandler(
    TvDbContext db,
    TvSelectionService selection,
    TvCommandRunner runner,
    IAgentPresenceReader presence,
    IOptions<TvModuleOptions> options)
{
    /// <summary>
    /// O agente confirma o pedido logo (ele só olha se a TV responde) e o aceite na TV vem depois, por <c>tv.permission.v1</c>:
    /// a espera aqui é a de um comando comum, nunca o minuto que o aviso fica na tela.
    /// </summary>
    public static readonly TimeSpan ReplyTimeout = TimeSpan.FromSeconds(12);

    // Só para o executor: o aviso não é comando para a TV e nunca vai à trilha (por isso não está em `TvCommandNames`).
    private const string LeaseCommandName = "tv.permission.lease";

    /// <summary>
    /// As TVs da conta que precisam do aceite. O administrador vê todas as TVs, mas o aviso é de quem as usa: para ele só
    /// entram a TV padrão e as que ele mesmo usa (filiado); as das outras contas ele resolve em Sistema, na TV.
    /// </summary>
    public async Task<PermissionPendingResponse> PendingAsync(Guid userId, bool isOwner, CancellationToken cancellationToken)
    {
        var visible = await selection.ListVisibleAsync(userId, isOwner, cancellationToken);
        var ids = visible.Select(tv => tv.Id).ToArray();
        var query = db.Tvs.AsNoTracking().Where(tv => ids.Contains(tv.Id) && tv.PermissionNeeded);
        if (isOwner)
        {
            query = query.Where(tv => tv.IsDefault || db.TvMembers.Any(member => member.TvId == tv.Id && member.UserId == userId));
        }

        var items = await query.OrderBy(tv => tv.Name).Select(tv => new PermissionPending(tv.Id, tv.Name)).ToListAsync(cancellationToken);
        return new PermissionPendingResponse(items);
    }

    /// <summary>
    /// Pede o aviso na TV escolhida (a que a requisição já resolveu pela regra de visibilidade). Agente que se apresentou
    /// sem a capacidade não recebe nada: a tela explica que o computador precisa atualizar. Agente que nunca se apresentou
    /// segue para o comando, que responde "fora do ar" como em qualquer outro.
    /// </summary>
    public async Task<PermissionRequestResult> RequestAsync(TvCommandOrigin origin, TvTarget tv, CancellationToken cancellationToken)
    {
        if (presence.Get(tv.AgentSlug) is { } info && !info.Capabilities.Contains(TvCapabilities.PermissionV1, StringComparer.Ordinal))
        {
            return new PermissionRequestResult(true, null);
        }

        var outcome = await runner.RunAsync(
            origin, TvCommandNames.PermissionRequest, null, TvMessages.PermissionRequest(), waitForReply: true, cancellationToken, ReplyTimeout);
        return new PermissionRequestResult(false, outcome);
    }

    /// <summary>
    /// Avisa o agente de que há (ou deixou de haver) uma tela de espera aberta num celular da conta. É só o aviso: segue
    /// uma via, sem esperar resposta, sem auditoria e sem gravar nada (a API não guarda o estado, pode haver várias
    /// instâncias), e sozinho nunca faz a TV pedir nada. Agente que se apresentou sem a capacidade não recebe nada.
    /// Ao fechar, um agente fora do ar não é problema: o prazo vence sozinho.
    /// </summary>
    public async Task<PermissionLeaseResult> LeaseAsync(TvCommandOrigin origin, TvTarget tv, PermissionLeaseRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(origin);
        ArgumentNullException.ThrowIfNull(tv);
        ArgumentNullException.ThrowIfNull(request);

        if (presence.Get(tv.AgentSlug) is { } info && !info.Capabilities.Contains(TvCapabilities.PermissionLeaseV1, StringComparer.Ordinal))
        {
            return new PermissionLeaseResult(new PermissionLeaseResponse(false, 0), null);
        }

        var seconds = request.Active ? options.Value.PermissionLeaseSeconds : 0;
        var outcome = await runner.RunAsync(
            origin,
            LeaseCommandName,
            null,
            TvMessages.PermissionLease(request.LeaseId, seconds),
            waitForReply: false,
            cancellationToken: cancellationToken,
            auditCommand: false);
        return outcome.IsDelivered || !request.Active
            ? new PermissionLeaseResult(new PermissionLeaseResponse(true, seconds), null)
            : new PermissionLeaseResult(null, outcome);
    }
}

internal static class PermissionEndpoint
{
    public const string UnsupportedType = "permission-unsupported";

    public static void MapPermission(this IEndpointRouteBuilder group)
    {
        group.MapGet("/permission", PendingAsync).RequireAuthorization(TvAuth.Module)
            .Produces<PermissionPendingResponse>().ProducesProblem(StatusCodes.Status401Unauthorized);
        group.MapPost("/permission/request", RequestAsync).RequireAuthorization(TvAuth.Control)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<TvCommandOk>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);
        group.MapPost("/permission/lease", LeaseAsync).RequireAuthorization(TvAuth.PermissionLease)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<PermissionLeaseResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable);
    }

    private static async Task<IResult> PendingAsync(
        ICurrentUser current, ClaimsPrincipal principal, PermissionHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return TvProblems.Unauthenticated();
        }

        var isOwner = string.Equals(AccountRoles.Of(principal), AccountRoles.Owner, StringComparison.Ordinal);
        return TypedResults.Ok(await handler.PendingAsync(userId, isOwner, cancellationToken));
    }

    private static async Task<IResult> LeaseAsync(
        PermissionLeaseRequest? request,
        ICurrentUser current,
        HttpContext http,
        ITvCurrentSelection selection,
        PermissionHandler handler,
        CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        if (request is null || request.LeaseId == Guid.Empty)
        {
            return ProblemDetailsExtensions.ValidationProblem(
                new Dictionary<string, string[]> { ["leaseId"] = ["Informe o identificador da tela de espera."] });
        }

        var result = await handler.LeaseAsync(origin, selection.Current, request, cancellationToken);
        return result.Response is { } response ? TypedResults.Ok(response) : TvProblems.Fail(result.Failure!);
    }

    private static async Task<IResult> RequestAsync(
        ICurrentUser current, HttpContext http, ITvCurrentSelection selection, PermissionHandler handler, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        // Só uma TV salva tem estado de permissão; sem linha não há TV.
        if (!selection.Current.IsPersisted)
        {
            return TypedResults.NotFound();
        }

        var result = await handler.RequestAsync(origin, selection.Current, cancellationToken);
        if (result.Unsupported)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "O computador da TV precisa ser atualizado para pedir a permissão.",
                type: ProblemDetailsExtensions.TypeBase + UnsupportedType);
        }

        return TvProblems.ToResult(result.Outcome!);
    }
}
