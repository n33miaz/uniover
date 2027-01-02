using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcControl;

internal static class PcFilesEndpoints
{
    /// <summary>A confirmação recente que abre a sessão de arquivos.</summary>
    public const string StepUpAction = "devices.pc-files";

    private static readonly string FilesPolicy = AccessPermissions.Policy(AccessPermissions.PcFiles);

    /// <summary>
    /// Mapeia o controle dos arquivos em <c>/api/v1/pc/files</c>. Todas pedem <c>pc:files</c> (só no PC que a conta pareou) e o balde próprio. Os
    /// nomes vão sempre no corpo, nunca no endereço, que passa por registros de terceiros.
    /// </summary>
    public static void MapPcFiles(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup("/api/v1/pc/files").WithPcSelection();
        group.MapGet("/roots", RootsAsync).OnlyForTheOwner().Protected().Produces<PcFilesRoots>();
        group.MapPost("/list", ListAsync).OnlyForTheOwner().Protected().Produces<PcFilesPage>().ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapPost("/change", ChangeAsync).OnlyForTheOwner().Protected()
            .Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapPost("/put", PutAsync).OnlyForTheOwner().Protected().Produces<PcFilesPutReady>().ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapPost("/get", GetAsync).OnlyForTheOwner().Protected().Produces<PcFilesGetReady>().ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapGet("/access", AccessAsync).OnlyForTheOwner().Protected().Produces<PcFilesAccess>();
        group.MapPost("/access/off", TurnOffAsync).OnlyForTheOwner().Protected().Produces<PcFilesAccess>();
        group.MapPost("/cancel", CancelAsync).OnlyForTheOwner().Protected()
            .Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status400BadRequest);
    }

    private static RouteHandlerBuilder Protected(this RouteHandlerBuilder builder) =>
        builder
            .RequireAuthorization(FilesPolicy)
            .RequireRateLimiting(RateLimitPolicies.PcFiles)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    private static Task<IResult> AccessAsync(
        ICurrentUser current, HttpContext http, PcFilesHandler handler, CancellationToken cancellationToken) =>
        AnswerAccessAsync(current, http, handler, turnOff: false, cancellationToken);

    private static Task<IResult> TurnOffAsync(
        ICurrentUser current, HttpContext http, PcFilesHandler handler, CancellationToken cancellationToken) =>
        AnswerAccessAsync(current, http, handler, turnOff: true, cancellationToken);

    private static async Task<IResult> AnswerAccessAsync(
        ICurrentUser current, HttpContext http, PcFilesHandler handler, bool turnOff, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        http.Response.Headers.CacheControl = "no-store";
        return await handler.AccessAsync(userId, turnOff, cancellationToken);
    }

    private static Task<IResult> RootsAsync(
        ICurrentUser current, HttpContext http, PcFilesHandler handler, IAuthorizationService authorization, CancellationToken cancellationToken) =>
        RunAsync(
            current, http, handler, authorization, [],
            () => new PcFilesCommand(
                PcMessages.FilesRootsQuery(), PcFilesHandler.RequestTimeout, AgentMessageTypes.PcFilesRootsV1, Answer: Read<PcFilesRoots>),
            cancellationToken);

    private static Task<IResult> ListAsync(
        PcFilesListRequest? request, ICurrentUser current, HttpContext http, PcFilesHandler handler, IAuthorizationService authorization,
        CancellationToken cancellationToken) =>
        RunAsync(
            current, http, handler, authorization, PcFilesValidator.List(request),
            () => new PcFilesCommand(
                PcMessages.FilesListQuery(request!), PcFilesHandler.RequestTimeout, AgentMessageTypes.PcFilesListV1, Answer: Read<PcFilesPage>),
            cancellationToken);

    private static Task<IResult> ChangeAsync(
        PcFilesChangeRequest? request, ICurrentUser current, HttpContext http, PcFilesHandler handler, IAuthorizationService authorization,
        CancellationToken cancellationToken) =>
        RunAsync(
            current, http, handler, authorization, PcFilesValidator.Change(request),
            () => new PcFilesCommand(
                PcMessages.FilesChange(request!), PcFilesHandler.ChangeTimeout, AuditEvent: PairingEvents.PcFilesChanged),
            cancellationToken);

    private static Task<IResult> PutAsync(
        PcFilesPutRequest? request, ICurrentUser current, HttpContext http, PcFilesHandler handler, IAuthorizationService authorization,
        CancellationToken cancellationToken) =>
        RunAsync(
            current, http, handler, authorization, PcFilesValidator.Put(request),
            () => new PcFilesCommand(
                PcMessages.FilesPutBegin(request!), PcFilesHandler.RequestTimeout, AgentMessageTypes.PcFilesPutReadyV1,
                PairingEvents.PcFilesSent, Read<PcFilesPutReady>),
            cancellationToken);

    private static Task<IResult> GetAsync(
        PcFilesGetRequest? request, ICurrentUser current, HttpContext http, PcFilesHandler handler, IAuthorizationService authorization,
        CancellationToken cancellationToken) =>
        RunAsync(
            current, http, handler, authorization, PcFilesValidator.Get(request),
            () => new PcFilesCommand(
                PcMessages.FilesGetBegin(request!), PcFilesHandler.RequestTimeout, AgentMessageTypes.PcFilesGetReadyV1,
                PairingEvents.PcFilesReceived, Read<PcFilesGetReady>),
            cancellationToken);

    private static Task<IResult> CancelAsync(
        PcFilesCancelRequest? request, ICurrentUser current, HttpContext http, PcFilesHandler handler, IAuthorizationService authorization,
        CancellationToken cancellationToken) =>
        RunAsync(
            current, http, handler, authorization, PcFilesValidator.Cancel(request),
            () => new PcFilesCommand(PcMessages.FilesCancel(request!.TargetId!.Value), PcFilesHandler.RequestTimeout),
            cancellationToken);

    private static async Task<IResult> RunAsync(
        ICurrentUser current,
        HttpContext http,
        PcFilesHandler handler,
        IAuthorizationService authorization,
        Dictionary<string, string[]> errors,
        Func<PcFilesCommand> command,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        // Os nomes dos arquivos são da pessoa: nada de cache no caminho.
        http.Response.Headers.CacheControl = "no-store";
        var caller = new PcFilesCaller(
            userId,
            current.SessionId,
            ClientInfo.From(http),
            async () => (await authorization.AuthorizeAsync(http.User, http, StepUp.Policy(StepUpAction))).Succeeded);
        return await handler.RunAsync(caller, command(), cancellationToken);
    }

    /// <summary>O gateway já validou a mensagem contra o contrato: os campos existem e têm o tipo certo.</summary>
    private static Ok<T> Read<T>(JsonElement body) => TypedResults.Ok(body.Deserialize<T>(JsonSerializerOptions.Web));
}
