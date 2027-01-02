using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.PhoneAccess;

/// <summary>What the two halves of a delivery share: the outcomes that are not only a word of the PC, and the line of the trail.</summary>
internal static class PhoneAccess
{
    public const string Ok = "ok";
    public const string Offline = "offline";
    public const string Unsupported = "unsupported";
    public const string DropPending = "drop_pending";
    public const string NotSelected = "tv_not_selected";
    public const string Expired = "expired";
    public const string Failed = "failed";
    public const string Unknown = "unknown";
    public const string Pending = "pending";

    /// <summary>Only a code of the closed list leaves the API.</summary>
    public static string ReasonOf(TvSendOutcome outcome, string[] reasons) =>
        outcome is { Status: TvSendStatus.CommandFailed, ErrorCode: { } code } && reasons.Contains(code, StringComparer.Ordinal) ? code : Failed;

    public static CommandAuditEntry Entry(
        string command, TvCommandOrigin origin, TvPhoneAccess delivery, string status, TvSendOutcome outcome, DateTimeOffset now) =>
        CommandAuditEntry.Create(
            origin.UserId, delivery.AgentSlug, command, null, status == Ok, status == Ok ? null : status,
            (int)outcome.Latency.TotalMilliseconds, origin.Client, now, delivery.TvId);
}

/// <summary>The PCs that may get the permission: the ones the account paired and the ones shared with it, also while they drive a TV.</summary>
internal sealed class PhoneAccessPcs(TvSharedPcs pcs)
{
    public async Task<bool> ReachesAsync(Guid userId, string agentSlug, CancellationToken cancellationToken) =>
        (await ReachedAsync(userId, cancellationToken)).Contains(agentSlug);

    public async Task<IReadOnlySet<string>> ReachedAsync(Guid userId, CancellationToken cancellationToken)
    {
        var agents = await pcs.ListWithOwnAsync(userId, cancellationToken);
        return agents.Paired.Concat(agents.Shared).Select(a => a.Slug).ToHashSet(StringComparer.Ordinal);
    }
}

internal static partial class PhoneAccessEndpoints
{
    private const int SealedMin = 128;
    private const int SealedMax = 2048;

    /// <summary>The rule of <c>tv.access.put.v1</c>: standard base64, with its padding and nothing after it.</summary>
    [GeneratedRegex(@"\A(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=|[A-Za-z0-9+/][AQgw]==)\z")]
    private static partial Regex SealedText();

    public static void MapPhoneAccess(this IEndpointRouteBuilder group)
    {
        Describe(group.MapPost("/tvs/{id:guid}/phone-access", BeginAsync)).Produces<BeginPhoneAccessResponse>();
        Describe(group.MapPost("/tvs/{id:guid}/phone-access/put", PutAsync)).Produces<PutPhoneAccessResponse>();
        Describe(group.MapDelete("/tvs/{id:guid}/phone-access/{agentSlug}", DropAsync)).Produces<DropPhoneAccessResponse>();
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder route) =>
        route.RequireTvOwner().RequireRateLimiting(RateLimitPolicies.Commands)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> BeginAsync(
        Guid id, BeginPhoneAccessRequest request, ICurrentUser current, HttpContext http, PhoneAccessPcs pcs,
        BeginPhoneAccessHandler handler, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        if (!BindAgentValidator.IsPlausibleSlug(request.AgentSlug))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: BindAgentValidator.AgentRefused);
        }

        if (!await pcs.ReachesAsync(origin.UserId, request.AgentSlug!, cancellationToken))
        {
            return PcNotFound();
        }

        return await handler.BeginAsync(origin, id, request.AgentSlug!, cancellationToken) is { } result
            ? TypedResults.Ok(result)
            : TvProblems.NotFound(joinedInto: null);
    }

    private static async Task<IResult> PutAsync(
        Guid id, PutPhoneAccessRequest request, ICurrentUser current, HttpContext http, PutPhoneAccessHandler handler,
        CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        if (request is not { TransferId: { } transferId, Sealed: { Length: >= SealedMin and <= SealedMax } text } || !SealedText().IsMatch(text))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: "Permissão inválida.");
        }

        return await handler.PutAsync(origin, id, transferId, text, cancellationToken) is { } result
            ? TypedResults.Ok(result)
            : PcNotFound();
    }

    private static async Task<IResult> DropAsync(
        Guid id, string agentSlug, ICurrentUser current, HttpContext http, DropPhoneAccessHandler handler, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        return await handler.DropAsync(origin, id, agentSlug, cancellationToken) is { } result ? TypedResults.Ok(result) : PcNotFound();
    }

    private static IResult PcNotFound() =>
        Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "PC não encontrado.");
}
