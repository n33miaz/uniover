using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Security;

namespace UniOver.Modules.Devices.Features.PcSharing;

internal static class PcSharingEndpoints
{
    public const string InvalidType = "pc-share-link-invalid";
    public const string TooManyType = "pc-too-many-share-links";

    /// <summary>The passkey confirmation of the administrator, the same of pairing a PC. The other accounts confirm with the password.</summary>
    private const string AdministratorAction = "tv.bind-agent";

    private static readonly string ModulePolicy = AccessPermissions.Policy(AccessPermissions.PcModule);

    /// <summary>
    /// Maps the sharing of a PC under <c>/api/v1/pc</c>. Every route asks for <c>module:pc</c>, and the ones of the owner answer the same 404
    /// about a PC of somebody else, shared or not, and about one that does not exist.
    /// </summary>
    public static void MapPcSharing(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup("/api/v1/pc");
        group.MapPost("/pcs/{id:guid}/share-links", CreateLinkAsync).ForOwner()
            .Produces<PcShareLinkCreated>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status409Conflict);
        group.MapGet("/pcs/{id:guid}/share-links", ListLinksAsync).ForOwner().Produces<PcShareLinkList>();
        group.MapDelete("/pcs/{id:guid}/share-links/{linkId:guid}", RevokeLinkAsync).ForOwner().Produces(StatusCodes.Status204NoContent);
        group.MapGet("/pcs/{id:guid}/members", ListMembersAsync).ForOwner().Produces<PcMemberList>();
        group.MapPut("/pcs/{id:guid}/members/{userId:guid}", ChangeMemberAsync).ForOwner()
            .Produces<PcMemberSummary>()
            .ProducesProblem(StatusCodes.Status400BadRequest);
        group.MapDelete("/pcs/{id:guid}/members/{userId:guid}", RemoveMemberAsync).ForOwner().Produces(StatusCodes.Status204NoContent);
        group.MapGet("/pcs/{id:guid}/history", HistoryAsync).ForOwner().Produces<PcHistory>();
        group.MapDelete("/pcs/{id:guid}/membership", LeaveAsync).Protected().Produces(StatusCodes.Status204NoContent);
        group.MapPost("/share-links/accept", AcceptAsync).Protected()
            .Produces<PcShareAccepted>()
            .ProducesProblem(StatusCodes.Status410Gone);
    }

    /// <summary>The permission that comes with a PC of the family is not enough here: nobody gives or accepts a PC with it.</summary>
    private static RouteHandlerBuilder Protected(this RouteHandlerBuilder route) => route
        .RequireAuthorization(ModulePolicy)
        .AddEndpointFilter(OnlyWithTheModuleAsync)
        .RequireRateLimiting(RateLimitPolicies.Commands)
        .ProducesProblem(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static RouteHandlerBuilder ForOwner(this RouteHandlerBuilder route) => route.Protected().AddEndpointFilter(OnlyOwnerAsync);

    private static async ValueTask<object?> OnlyWithTheModuleAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        return http.RequestServices.GetRequiredService<ICurrentUser>().UserId is not { } userId
            || string.Equals(AccountRoles.Of(http.User), AccountRoles.Owner, StringComparison.Ordinal)
            || await http.RequestServices.GetRequiredService<IAccessGrants>()
                .HasOwnAsync(userId, AccessPermissions.PcModule, http.RequestAborted)
                    ? await next(context)
                    : Results.StatusCode(StatusCodes.Status403Forbidden);
    }

    private static async ValueTask<object?> OnlyOwnerAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        if (http.RequestServices.GetRequiredService<ICurrentUser>().UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        return Guid.TryParse(http.GetRouteValue("id") as string, out var pcId)
            && await http.RequestServices.GetRequiredService<PcSharingHandler>().OwnsAsync(userId, pcId, http.RequestAborted)
                ? await next(context)
                : Results.NotFound();
    }

    private static async Task<IResult> CreateLinkAsync(
        Guid id, PcScopesRequest? request, ICurrentUser current, HttpContext http, PcSharingHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (PcMemberScopeNames.Parse(request?.Scopes) is not { } scopes)
        {
            return InvalidScopes();
        }

        if (!await IsConfirmedAsync(http))
        {
            return ConfirmationRequired(http);
        }

        var (link, full) = await handler.CreateLinkAsync(userId, id, scopes, ClientInfo.From(http), cancellationToken);
        if (full)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "Há links demais esperando para este computador. Cancele algum antes.",
                type: ProblemDetailsExtensions.TypeBase + TooManyType);
        }

        if (link is null)
        {
            return Results.NotFound();
        }

        // The secret only exists in this answer: no intermediary may keep it.
        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(link);
    }

    private static async Task<IResult> ListLinksAsync(Guid id, PcSharingHandler handler, CancellationToken cancellationToken) =>
        TypedResults.Ok(await handler.ListLinksAsync(id, cancellationToken));

    private static async Task<IResult> RevokeLinkAsync(
        Guid id, Guid linkId, ICurrentUser current, HttpContext http, PcSharingHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } userId
            ? RemoteCareProblems.Unauthenticated()
            : Done(await handler.RevokeLinkAsync(userId, id, linkId, ClientInfo.From(http), cancellationToken));

    private static async Task<IResult> AcceptAsync(
        AcceptPcShareLinkRequest? request, ICurrentUser current, HttpContext http, PcSharingHandler handler, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        return await handler.AcceptAsync(userId, request?.Secret, ClientInfo.From(http), cancellationToken) is { } accepted
            ? TypedResults.Ok(accepted)
            : Results.Problem(
                statusCode: StatusCodes.Status410Gone,
                title: "Este link não vale mais. Peça outro.",
                type: ProblemDetailsExtensions.TypeBase + InvalidType);
    }

    private static async Task<IResult> ListMembersAsync(Guid id, PcSharingHandler handler, CancellationToken cancellationToken) =>
        TypedResults.Ok(await handler.ListMembersAsync(id, cancellationToken));

    private static async Task<IResult> ChangeMemberAsync(
        Guid id, Guid userId, PcScopesRequest? request, ICurrentUser current, HttpContext http, PcSharingHandler handler,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } ownerId)
        {
            return RemoteCareProblems.Unauthenticated();
        }

        if (PcMemberScopeNames.Parse(request?.Scopes) is not { } scopes)
        {
            return InvalidScopes();
        }

        var change = await handler.ChangeMemberAsync(
            ownerId, id, userId, scopes, () => IsConfirmedAsync(http), ClientInfo.From(http), cancellationToken);
        return change switch
        {
            { NeedsConfirmation: true } => ConfirmationRequired(http),
            { Member: { } member } => TypedResults.Ok(member),
            _ => Results.NotFound(),
        };
    }

    private static async Task<IResult> RemoveMemberAsync(
        Guid id, Guid userId, ICurrentUser current, HttpContext http, PcSharingHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } ownerId
            ? RemoteCareProblems.Unauthenticated()
            : Done(await handler.RemoveMemberAsync(ownerId, id, userId, ClientInfo.From(http), cancellationToken));

    private static async Task<IResult> LeaveAsync(
        Guid id, ICurrentUser current, HttpContext http, PcSharingHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } userId
            ? RemoteCareProblems.Unauthenticated()
            : Done(await handler.LeaveAsync(userId, id, ClientInfo.From(http), cancellationToken));

    private static async Task<IResult> HistoryAsync(
        Guid id, ICurrentUser current, PcSharingHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } ownerId
            ? RemoteCareProblems.Unauthenticated()
            : TypedResults.Ok(await handler.HistoryAsync(ownerId, id, cancellationToken));

    private static IResult Done(bool found) => found ? TypedResults.NoContent() : Results.NotFound();

    private static ProblemHttpResult InvalidScopes() => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
    {
        ["scopes"] = ["Escolha control, screen ou power."],
    });

    private static string ConfirmationOf(HttpContext http) =>
        string.Equals(AccountRoles.Of(http.User), AccountRoles.Owner, StringComparison.Ordinal) ? AdministratorAction : GuestStepUpActions.PairSelf;

    /// <summary>The session recently confirmed the change: the administrator with the passkey, everybody else with the password.</summary>
    private static async Task<bool> IsConfirmedAsync(HttpContext http) =>
        (await http.RequestServices.GetRequiredService<IAuthorizationService>()
            .AuthorizeAsync(http.User, resource: null, new StepUpRequirement(ConfirmationOf(http)))).Succeeded;

    private static IResult ConfirmationRequired(HttpContext http) => Results.Problem(
        statusCode: StatusCodes.Status403Forbidden,
        title: "Esta ação precisa ser confirmada.",
        type: ProblemDetailsExtensions.TypeBase + StepUp.RequiredProblemType,
        extensions: new Dictionary<string, object?> { ["code"] = StepUp.RequiredCode, ["action"] = ConfirmationOf(http) });
}
