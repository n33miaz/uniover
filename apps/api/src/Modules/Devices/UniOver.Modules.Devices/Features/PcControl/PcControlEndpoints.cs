using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

internal static partial class PcControlEndpoints
{
    private static readonly string ModulePolicy = AccessPermissions.Policy(AccessPermissions.PcModule);

    /// <summary>A confirmação recente que desligar, reiniciar e encerrar a sessão do PC pedem ao dono.</summary>
    public const string PowerStepUpAction = "devices.pc-power";

    /// <summary>Mapeia as rotas do controle do PC em <c>/api/v1/pc</c>. Todas pedem a permissão <c>module:pc</c> (o dono tem todas).</summary>
    public static void MapPcControl(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup("/api/v1/pc").WithPcSelection();

        group.MapGet("/status", StatusAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<PcStatusResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        // O que toca agora: leitura que o app repete a cada poucos segundos com a tela da mídia aberta.
        group.MapGet("/now-playing", NowPlayingAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .Produces<PcNowPlaying>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

        // A área de transferência pode ter uma senha: balde das ações raras (20 por minuto) e trilha em cada uso. Ler é só da conta que
        // pareou o PC: quem recebeu o controle sem a tela não veria esse texto de outro jeito.
        group.MapPost("/clipboard/read", ReadClipboardAsync).OnlyForTheOwner()
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcPower)
            .Produces<PcClipboardText>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

        group.MapPost("/clipboard/write", WriteClipboardAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcPower)
            .WithCommonProblems();

        group.MapPost("/pointer", PointerAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcPointer)
            .WithCommonProblems();

        group.MapPost("/click", ClickAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .WithCommonProblems();

        group.MapPost("/key", KeyAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .WithCommonProblems();

        // Soltar um modificador segurado: balde próprio, para a soltura nunca esperar na fila dos apertos (um 429 aqui
        // deixaria o Alt preso até o agente soltar sozinho, 30 s depois).
        group.MapPost("/key/release", KeyReleaseAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcKeyRelease)
            .WithCommonProblems();

        group.MapPost("/text", TextAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .WithCommonProblems();

        group.MapPost("/media", MediaAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .WithCommonProblems();

        // O zoom da pinça e o volume absoluto: o balde das entradas (cliques, teclas, texto, mídia), como a mídia.
        group.MapPost("/zoom", ZoomAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .WithCommonProblems();

        group.MapPost("/volume", VolumeAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcInput)
            .WithCommonProblems();

        // Desligar e reiniciar devolvem a contagem aceita (200); as outras ações, 204.
        group.MapPost("/power", PowerAsync).ForMembersWith(PcMemberScopes.Power)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcPower)
            .Produces<PcPowerScheduled>()
            .WithCommonProblems();

        group.MapPost("/apps/{appId}/launch", LaunchAsync).ForMembersWith(PcMemberScopes.Control)
            .RequireAuthorization(ModulePolicy)
            .RequireRateLimiting(RateLimitPolicies.PcPower)
            .WithCommonProblems();
    }

    private static RouteHandlerBuilder WithCommonProblems(this RouteHandlerBuilder builder) =>
        builder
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

    private static Task<IResult> StatusAsync(
        ICurrentUser current, PcControlHandler handler, HttpContext http, CancellationToken cancellationToken) =>
        current.UserId is { } userId
            ? handler.StatusAsync(userId, ClientInfo.From(http).Ip, cancellationToken)
            : Task.FromResult(RemoteCareProblems.Unauthenticated());

    private static async Task<IResult> PowerAsync(
        PcPowerRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler,
        IAuthorizationService authorization, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Power(request);
        if (errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        var name = request!.Action!;
        // Desligar, reiniciar e encerrar a sessão fecham o trabalho aberto: o dono confirma com a passkey há pouco, antes de
        // qualquer coisa ir ao agente. O convidado não tem passkey: segue com a confirmação na folha, no próprio PC ou no que recebeu
        // com a energia.
        if (name is ("SHUTDOWN" or "RESTART" or "LOGOFF") && AccountRoles.Of(http.User) == AccountRoles.Owner)
        {
            var result = await authorization.AuthorizeAsync(http.User, http, StepUp.Policy(PowerStepUpAction));
            if (!result.Succeeded)
            {
                return PcProblems.StepUpRequired(PowerStepUpAction);
            }
        }

        var auditEvent = PowerAuditEvent(PcMessages.PowerV2Actions[name]);
        // A v1 sempre que a ação cabe nela (um agente anterior à v2 segue funcionando); só as quatro novas pedem a capacidade, e sem ela o
        // pedido volta como 409 pc-key-unsupported sem enviar nada. Hibernar pede a sua própria: o agente só a declara com a hibernação
        // ligada no PC.
        var v2Action = PcMessages.PowerV2Actions[name];
        if (request.DelaySeconds is { } delay)
        {
            return await handler.PowerAsync(
                userId, PcMessages.ScheduledShutdown(delay), auditEvent, null, ClientInfo.From(http), cancellationToken,
                PcMessages.PowerScheduleCapability, request.ForcedCloseWarned, TimeSpan.FromSeconds(delay));
        }

        return PcMessages.PowerActions.TryGetValue(name, out var legacy)
            ? await handler.PowerAsync(
                userId, PcMessages.Power(legacy), auditEvent, request.CountdownId, ClientInfo.From(http), cancellationToken,
                forcedCloseWarned: request.ForcedCloseWarned)
            : await handler.PowerAsync(
                userId,
                PcMessages.PowerV2(v2Action),
                auditEvent,
                request.CountdownId,
                ClientInfo.From(http),
                cancellationToken,
                PcMessages.PowerV2CapabilityFor(v2Action),
                request.ForcedCloseWarned);
    }

    private static string PowerAuditEvent(PcPowerV2BodyAction action) => action switch
    {
        PcPowerV2BodyAction.Lock => PairingEvents.PcLock,
        PcPowerV2BodyAction.Sleep => PairingEvents.PcSleep,
        PcPowerV2BodyAction.Shutdown => PairingEvents.PcShutdown,
        PcPowerV2BodyAction.Restart => PairingEvents.PcRestart,
        PcPowerV2BodyAction.Logoff => PairingEvents.PcLogoff,
        PcPowerV2BodyAction.Hibernate => PairingEvents.PcHibernate,
        PcPowerV2BodyAction.MonitorOff => PairingEvents.PcMonitorOff,
        _ => PairingEvents.PcShutdownCancelled,
    };

    private static async Task<IResult> NowPlayingAsync(
        ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        // O que toca é da pessoa: nada de cache no caminho.
        http.Response.Headers.CacheControl = "no-store";
        return await handler.NowPlayingAsync(userId, ClientInfo.From(http), cancellationToken);
    }

    private static async Task<IResult> ReadClipboardAsync(
        ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        return await handler.ReadClipboardAsync(userId, ClientInfo.From(http), cancellationToken);
    }

    private static async Task<IResult> WriteClipboardAsync(
        PcClipboardWriteRequest? request, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        var errors = PcValidator.Clipboard(request);
        return errors.Count > 0
            ? ProblemDetailsExtensions.ValidationProblem(errors)
            : await handler.WriteClipboardAsync(userId, request!.Text!, ClientInfo.From(http), cancellationToken);
    }

    private static async Task<IResult> LaunchAsync(
        string appId, ICurrentUser current, HttpContext http, PcControlHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        return await handler.LaunchAsync(userId, appId, ClientInfo.From(http), cancellationToken);
    }
}
