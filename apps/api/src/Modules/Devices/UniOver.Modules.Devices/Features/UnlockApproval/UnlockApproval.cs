using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.UnlockApproval;

/// <summary>Quantas conexões do agente foram abertas, de quantas pediram, e por quantos segundos. A prova nunca volta por aqui.</summary>
internal sealed record UnlockApprovalResponse(int Opened, int Requested, int Seconds);

internal sealed record UnlockApprovalCommand(Guid UserId, ClaimsPrincipal User, Guid AgentId, ClientInfo Client);

/// <summary>
/// Aprova agir na tela de bloqueio de um PC (ADR 0041): o dono daquele PC confirma com a passkey, a API pede os códigos ao
/// agente, assina uma prova para cada um e as entrega. Códigos, provas e chaves nunca vão para o registro nem para o banco.
/// </summary>
internal sealed class UnlockApprovalHandler(
    DevicesDbContext db,
    IAgentPresenceReader presence,
    AgentConnections connections,
    IAgentGateway gateway,
    IAuthorizationService authorization,
    IAccessGrants grants,
    UnlockSigningKeys keys,
    UnlockExchanges exchanges,
    UnlockAttemptLimiter limiter,
    PairingAuditWriter audit,
    IOptions<DevicesModuleOptions> options)
{
    public const string Capability = "pc.unlock.v1";

    /// <summary>Ação da confirmação com a passkey. O Identity a trata como de uso único.</summary>
    public const string StepUpAction = "devices.pc-unlock";

    /// <summary>Quanto esperar o agente em cada passo: ele só fala com o ajudante no mesmo PC.</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(10);

    /// <summary>Folga para a resposta chegar depois do resultado do comando (o agente a manda antes, em ordem).</summary>
    public static readonly TimeSpan ReplyGrace = TimeSpan.FromSeconds(2);

    public async Task<IResult> HandleAsync(UnlockApprovalCommand command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);
        var settings = options.Value.UnlockApproval;

        if (!limiter.TryTakePerson(command.UserId, settings.AttemptsPerMinutePerPerson))
        {
            return await RefuseAsync(command, null, PairingEvents.PcUnlockRefusedLimit, UnlockProblems.TooMany());
        }

        // Vale para toda conta, pelo banco e não pelo token: a política da rota não consulta o banco para o administrador, e o
        // token de uma conta desativada valeria até vencer. Vem antes de procurar o PC, para a recusa não contar se ele existe.
        // O código da linha é o de quando a recusa era por papel: trocá-lo separaria os registros antigos dos novos.
        if (!await grants.HasOwnAsync(command.UserId, AccessPermissions.PcModule, cancellationToken))
        {
            return await RefuseAsync(command, null, PairingEvents.PcUnlockRefusedRole, UnlockProblems.Forbidden());
        }

        var agent = await db.Agents.AsNoTracking()
            .Where(a => a.Id == command.AgentId && a.RevokedAt == null)
            .Select(a => new { a.Id, a.Slug, a.PairedBy })
            .SingleOrDefaultAsync(cancellationToken);

        // Administrador ou convidado, só quem pareou este PC. O 404 não conta a ninguém que o PC de outra pessoa existe.
        if (agent is null || agent.PairedBy != command.UserId)
        {
            return await RefuseAsync(command, agent?.Id, PairingEvents.PcUnlockRefusedOwner, TypedResults.NotFound());
        }

        // Depois de conferir o dono, para outra pessoa não gastar as tentativas do PC dele.
        if (!limiter.TryTakePc(agent.Id, settings.AttemptsPerMinutePerPc))
        {
            return await RefuseAsync(command, agent.Id, PairingEvents.PcUnlockRefusedLimit, UnlockProblems.TooMany());
        }

        await connections.WaitForArrivalAsync([agent.Slug], cancellationToken);

        // A capacidade e a sessão saem da mesma leitura, e só esta sessão recebe as duas mensagens: um agente que reconectar
        // no meio (talvez de uma versão anterior, que não declara a capacidade) não recebe nada.
        if (presence.Get(agent.Slug) is not { Connected: true, HelloAt: not null, SessionId: { } session } info)
        {
            return await RefuseAsync(command, agent.Id, PairingEvents.PcUnlockRefusedOffline, RemoteCareProblems.Offline());
        }

        if (!info.Capabilities.Contains(Capability, StringComparer.Ordinal))
        {
            return await RefuseAsync(command, agent.Id, PairingEvents.PcUnlockRefusedOutdated, RemoteCareProblems.Outdated());
        }

        // A vez do agente vem antes da passkey: "já há um pedido" não gasta o toque do dono.
        using var exchange = exchanges.TryBegin(agent.Slug);
        if (exchange is null)
        {
            return await RefuseAsync(command, agent.Id, PairingEvents.PcUnlockRefusedBusy, UnlockProblems.Busy());
        }

        // Conferir gasta a confirmação (uso único). Só aqui: a política na rota também a gastaria.
        if (!(await authorization.AuthorizeAsync(command.User, null, StepUp.Policy(StepUpAction))).Succeeded)
        {
            return await RefuseAsync(command, agent.Id, PairingEvents.PcUnlockRefusedPasskey, UnlockProblems.StepUpRequired());
        }

        // Daqui em diante o toque já foi gasto: o app que desconecta não interrompe, para sempre sobrar a linha do desfecho.
        return await ExchangeAsync(command, agent.Id, exchange, session, settings.ProofSeconds);
    }

    private async Task<IResult> ExchangeAsync(
        UnlockApprovalCommand command, Guid agentId, UnlockExchanges.Exchange exchange, Guid session, int seconds)
    {
        var (codes, failure) = await AskAsync(
            exchange, session, AgentMessageTypes.PcUnlockRequestV1, new JsonObject(), exchange.Codes);
        if (codes is not { IsValid: true })
        {
            return await RefuseAsync(command, agentId, PairingEvents.PcUnlockRefusedCodes, failure ?? UnlockProblems.NoCodes());
        }

        if (keys.For(codes.KeyIds) is not { } key)
        {
            return await RefuseAsync(command, agentId, PairingEvents.PcUnlockRefusedKey, UnlockProblems.UnknownKey());
        }

        // O PC é o do cadastro, nunca o que o agente disser.
        var proofs = new JsonArray();
        foreach (var code in codes.Codes)
        {
            proofs.Add(JsonValue.Create(Convert.ToHexStringLower(key.Prove(exchange.AgentSlug, codes.Session, code, seconds))));
        }

        // A linha da aprovação é gravada antes de a prova sair: se o banco falhar, nada é entregue.
        await WriteAuditAsync(command, agentId, PairingEvents.PcUnlockApproved);

        (var accepted, failure) = await AskAsync(
            exchange, session, AgentMessageTypes.PcUnlockProofsV1, new JsonObject { ["proofs"] = proofs }, exchange.Accepted);
        var opened = accepted?.Count == codes.Codes.Count ? accepted.Count(a => a) : 0;
        if (opened < codes.Codes.Count)
        {
            await WriteAuditAsync(command, agentId, PairingEvents.PcUnlockFailed);
        }

        return opened > 0
            ? TypedResults.Ok(new UnlockApprovalResponse(opened, codes.Codes.Count, seconds))
            : failure ?? UnlockProblems.NotOpened();
    }

    /// <summary>Manda uma das duas mensagens à sessão conferida e espera a resposta dela; nulo, com o problema, se não veio.</summary>
    private async Task<(T? Reply, IResult? Failure)> AskAsync<T>(
        UnlockExchanges.Exchange exchange, Guid session, string type, JsonObject body, TaskCompletionSource<T> answer)
        where T : class
    {
        body["requestId"] = exchange.RequestId;
        var message = new OutboundMessage(type, JsonSerializer.SerializeToElement(body), AgentDelivery.Immediate)
        {
            RequiredSessionId = session,
        };
        var reply = await gateway.RequestAsync(exchange.AgentSlug, message, RequestTimeout, CancellationToken.None);
        if (reply.IsFailure)
        {
            return (null, RemoteCareProblems.FromGateway(reply.Error));
        }

        return reply.Value.Ok
            ? (await exchange.WaitAsync(answer, ReplyGrace), null)
            : (null, RemoteCareProblems.CommandFailed(reply.Value.Error?.Code));
    }

    private async Task<IResult> RefuseAsync(UnlockApprovalCommand command, Guid? agentId, string auditEvent, IResult problem)
    {
        await WriteAuditAsync(command, agentId, auditEvent);
        return problem;
    }

    private async Task WriteAuditAsync(UnlockApprovalCommand command, Guid? agentId, string auditEvent)
    {
        audit.Add(auditEvent, command.Client, agentId: agentId, userId: command.UserId);
        await db.SaveChangesAsync(CancellationToken.None);
    }
}

internal static class UnlockProblems
{
    public static IResult TooMany() =>
        Problem(StatusCodes.Status429TooManyRequests, "unlock-rate-limited", "Muitas tentativas. Espere um minuto e tente de novo.");

    public static IResult Forbidden() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden, title: "Esta conta não tem acesso ao controle do computador.");

    public static IResult Busy() =>
        Problem(StatusCodes.Status409Conflict, "unlock-in-progress", "Já há uma liberação em andamento para este computador.");

    public static IResult NoCodes() =>
        Problem(StatusCodes.Status502BadGateway, "unlock-codes-missing", "O agente não mandou os códigos da tela de bloqueio.");

    public static IResult UnknownKey() =>
        Problem(StatusCodes.Status409Conflict, "unlock-key-unknown", "Este computador não aceita a chave desta API. Instale o UniOver de novo nele.");

    public static IResult NotOpened() =>
        Problem(StatusCodes.Status502BadGateway, "unlock-not-opened", "O computador não liberou a tela de bloqueio.");

    public static IResult StepUpRequired() => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Esta ação precisa da confirmação com a passkey.",
        type: ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
        extensions: new Dictionary<string, object?>
        {
            ["code"] = StepUp.RequiredCode,
            ["action"] = UnlockApprovalHandler.StepUpAction,
        });

    private static IResult Problem(int status, string type, string title) =>
        Results.Problem(statusCode: status, title: title, type: ProblemDetailsExtensions.TypeBase + type);
}

internal static class UnlockApprovalEndpoint
{
    /// <summary>
    /// Qualquer conta ativa chega ao tratador, que confere a permissão e o dono do PC: assim essas recusas ficam na auditoria.
    /// Token de agente, token de presença e cookie não são contas e param aqui.
    /// </summary>
    public const string Policy = "devices:unlock-approval";

    public static void ConfigurePolicy(AuthorizationPolicyBuilder policy) =>
        policy.RequireAccountRole(AccountRoles.Owner, AccountRoles.Guest).RequireActiveAccount();

    /// <summary>Só existe com a opção ligada e uma chave válida; senão a API responde como a uma rota desconhecida.</summary>
    public static void MapUnlockApproval(this IEndpointRouteBuilder group, UnlockSigningKeys keys)
    {
        if (!keys.Available)
        {
            return;
        }

        group.MapPost("/agents/{id:guid}/unlock-approval", HandleAsync)
            .RequireAuthorization(Policy)
            .RequireRateLimiting(RateLimitPolicies.Maintenance)
            .Produces<UnlockApprovalResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);
    }

    private static async Task<IResult> HandleAsync(
        Guid id, ICurrentUser current, HttpContext http, UnlockApprovalHandler handler, CancellationToken cancellationToken) =>
        current.UserId is { } userId
            ? await handler.HandleAsync(new UnlockApprovalCommand(userId, http.User, id, ClientInfo.From(http)), cancellationToken)
            : RemoteCareProblems.Unauthenticated();
}
