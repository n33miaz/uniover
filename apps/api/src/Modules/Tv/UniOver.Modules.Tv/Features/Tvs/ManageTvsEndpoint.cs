using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Features.Selection;

namespace UniOver.Modules.Tv.Features.Tvs;

internal static class ManageTvsEndpoint
{
    public static void MapTvs(this IEndpointRouteBuilder group)
    {
        group.MapGet("/tvs", ListAsync).RequireAuthorization(TvAuth.Module).ServeWhoOnlyReceives().Produces<TvListResponse>();
        group.MapPost("/tvs", CreateAsync).RequireAuthorization(TvAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands).Produces<TvSummary>().ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapPatch("/tvs/{id:guid}", UpdateAsync).RequireTvOwner()
            .RequireRateLimiting(RateLimitPolicies.Commands).Produces<TvSummary>().ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapDelete("/tvs/{id:guid}", DeleteAsync).RequireTvOwner()
            .RequireRateLimiting(RateLimitPolicies.Commands).Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapGet("/tvs/{id:guid}/members", MembersAsync).RequireTvOwner().Produces<TvMembersResponse>();
        group.MapGet("/tvs/{id:guid}/cleanup-reports", CleanupReportsAsync).RequireTvOwner().Produces<TvCleanupReportsResponse>();
        group.MapGet("/tvs/{id:guid}/apps", AppsAsync).RequireTvOwner().Produces<TvAppsResponse>();
        group.MapGet("/tvs/{id:guid}/focus-catalog", FocusCatalogAsync).RequireTvOwner().Produces<TvFocusCatalogResponse>();
        group.MapPut("/tvs/{id:guid}/members", ReplaceMembersAsync).RequireTvOwner()
            .RequireRateLimiting(RateLimitPolicies.Commands).Produces<TvMembersResponse>()
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    /// <param name="followsJoined">The app moves its link by <c>joined</c>. Without it, a TV without a PC in this list waits some days to be joined.</param>
    private static async Task<IResult> ListAsync(
        bool? followsJoined, ICurrentUser current, TvSelectionService selection, ManageTvsHandler handler, TvsWithoutPcHandler withoutPc,
        CancellationToken ct)
    {
        if (current.UserId is not { } userId) return TvProblems.Unauthenticated();
        var listed = await selection.ListAsync(userId, ct, toOldApp: followsJoined != true);
        if (followsJoined != true) await withoutPc.SeenByAppThatForgetsAsync(listed, ct);
        return TypedResults.Ok(await handler.DescribeAsync(listed, ct) with
        {
            Joined = [.. listed.SelectMany(l => l.Joined.Select(from => new TvJoined(from, l.Tv.Id))).OrderBy(j => j.Id)],
        });
    }

    /// <summary>
    /// The answer to a change describes the TV as the list does. Only its owner changes it; who connects one through a shared PC does
    /// not own it, and the PC is not named.
    /// </summary>
    private static async Task<TvSummary?> ForAccountAsync(
        TvSummary? tv, Guid userId, TvSelectionService selection, CancellationToken ct, bool isOwner = true) =>
        tv is null ? null : tv with
        {
            AgentSlug = isOwner ? tv.AgentSlug : null,
            IsOwner = isOwner,
            IsAccountDefault = (await selection.ResolveAsync(userId, requestedId: null, ct))?.Id == tv.Id,
        };

    /// <param name="followsJoined">The same as in the list, said by the app that registers a TV without a PC.</param>
    private static async Task<IResult> CreateAsync(
        bool? followsJoined, CreateTvRequest? request, ICurrentUser current, HttpContext http, ManageTvsHandler handler, TvsWithoutPcHandler withoutPc, TvLinkedAgents linked,
        TvSharedPcs sharedPcs, SharedPcHolds holds, NearbyTvIds nearbyIds, TvSelectionService selection, CancellationToken ct)
    {
        if (request is null || TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (request.AgentSlug is null) return await RegisterWithoutPcAsync(request, followsJoined == true, origin, withoutPc, selection, ct);
        if (request.Family is not null || request.DeviceHash is not null || request.Separate is not null) return Result(null, "invalid");
        if (!await linked.IsLinkedAsync(origin.UserId, request.AgentSlug, ct))
        {
            return await CreateOnSharedPcAsync(request, origin, http, handler, sharedPcs, holds, nearbyIds, selection, ct);
        }

        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        var (tv, error) = await handler.CreateAsync(request, origin, ct);
        if (tv is not null)
        {
            holds.End(request.AgentSlug);
            await nearbyIds.RegisteredAsync(tv.Id, request.AgentSlug, origin.UserId);
        }

        return Result(await ForAccountAsync(tv, origin.UserId, selection, ct), error);
    }

    /// <summary>
    /// The TV goes on a PC of another account, shared with this one and free. Any other PC that this account did not pair gets the
    /// same answer as an unknown one. Looked at before the confirmation, so nobody confirms in vain, and again after it.
    /// </summary>
    private static async Task<IResult> CreateOnSharedPcAsync(
        CreateTvRequest request, TvCommandOrigin origin, HttpContext http, ManageTvsHandler handler, TvSharedPcs sharedPcs,
        SharedPcHolds holds, NearbyTvIds nearbyIds, TvSelectionService selection, CancellationToken ct)
    {
        var slug = request.AgentSlug!;
        var access = await sharedPcs.AccessAsync(origin.UserId, slug, ct);
        if (access == SharedPcAccess.Free && await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        SharedPcHolds.Hold? before = null;
        if (access == SharedPcAccess.Free) (access, before) = await sharedPcs.TryHoldAsync(origin.UserId, slug, ct);
        if (access != SharedPcAccess.Free) return Result(null, access == SharedPcAccess.InUse ? "agent-in-use" : "invalid");

        TvSummary? tv = null;
        string? error;
        try
        {
            (tv, error) = await handler.CreateAsync(request, origin, ct, throughSharedPc: true);
        }
        finally
        {
            if (tv is null) holds.Restore(slug, origin.UserId, before);
            else holds.End(slug);
        }

        if (tv is not null) await nearbyIds.RegisteredAsync(tv.Id, slug, origin.UserId);

        return Result(await ForAccountAsync(tv, origin.UserId, selection, ct, isOwner: false), error);
    }

    /// <summary>Asks for no confirmation: it only creates a record of the account, and reaches no PC and no TV.</summary>
    private static async Task<IResult> RegisterWithoutPcAsync(
        CreateTvRequest request, bool phonesFollow, TvCommandOrigin origin, TvsWithoutPcHandler handler, TvSelectionService selection, CancellationToken ct)
    {
        var errors = TvWithoutPcValidator.Validate(request, out var name);
        if (errors.Count > 0) return ProblemDetailsExtensions.ValidationProblem(errors);
        var (tv, known) = await handler.RegisterAsync(
            name!, request.Family!, request.DeviceHash!, request.Separate == true, phonesFollow, origin, ct);
        if (known is { } tvId)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "Esta TV parece já estar na sua conta.",
                type: ProblemDetailsExtensions.TypeBase + "tv-already-registered",
                extensions: new Dictionary<string, object?> { ["tvId"] = tvId });
        }

        return Result(await ForAccountAsync(tv, origin.UserId, selection, ct), tv is null ? "too-many" : null);
    }

    private static async Task<IResult> UpdateAsync(
        Guid id, UpdateTvRequest? request, ICurrentUser current, HttpContext http, ManageTvsHandler handler, TvsWithoutPcHandler withoutPc,
        TvSelectionService selection, CancellationToken ct)
    {
        if (request is null || TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        var missing = await TvOwnerAccess.MissingConfirmationAsync(http);
        // The administrator confirms every change of the TV; the other owners, only a change of PC.
        if (missing is not null && TvLinkedAgents.IsAdministrator(http.User)) return missing;
        if (request.SameAs is { } sameAs)
        {
            if (request != new UpdateTvRequest(null, null, SameAs: sameAs, NameFrom: request.NameFrom)
                || (request.NameFrom is { } named && named != id && named != sameAs)) return Result(null, "invalid");
            if (missing is not null) return missing;
            var (joined, refusal) = await withoutPc.MergeAsync(id, sameAs, origin, ct, request.NameFrom);
            return Result(await ForAccountAsync(joined, origin.UserId, selection, ct), refusal);
        }

        if (request.NameFrom is not null) return Result(null, "invalid");
        var (tv, error) = await handler.UpdateAsync(id, request, origin, moveConfirmed: missing is null, ct);
        return missing is not null && error == ManageTvsHandler.ConfirmationMissing
            ? missing
            : Result(await ForAccountAsync(tv, origin.UserId, selection, ct), error);
    }

    private static async Task<IResult> DeleteAsync(Guid id, ICurrentUser current, HttpContext http, ManageTvsHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        return await handler.DeleteAsync(id, origin, ct) ? TypedResults.NoContent() : TypedResults.NotFound();
    }

    private static async Task<IResult> MembersAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.MembersAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> CleanupReportsAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.CleanupReportsAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> FocusCatalogAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.FocusCatalogAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> AppsAsync(Guid id, ManageTvsHandler handler, CancellationToken ct) =>
        await handler.AppsAsync(id, ct) is { } result ? TypedResults.Ok(result) : TypedResults.NotFound();

    private static async Task<IResult> ReplaceMembersAsync(
        Guid id, UpdateTvMembersRequest? request, ICurrentUser current, HttpContext http, ManageTvsHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        // Only the administrator picks accounts by id; the other owners remove people here.
        var (members, additionRefused) = await handler.ReplaceMembersAsync(
            id, request?.UserIds, mayAdd: TvLinkedAgents.IsAdministrator(http.User), origin, ct);
        if (additionRefused)
        {
            return ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
            {
                ["userIds"] = ["Aqui você só pode retirar pessoas desta TV."],
            });
        }

        return members is null ? TypedResults.NotFound() : TypedResults.Ok(members);
    }

    /// <summary>One type, which the screens already know; <c>reason</c> tells the refusals apart.</summary>
    private static IResult MergeRefused(string reason, string title) => Results.Problem(
        statusCode: StatusCodes.Status409Conflict, title: title, type: ProblemDetailsExtensions.TypeBase + "tv-merge-refused",
        extensions: new Dictionary<string, object?> { ["reason"] = reason });

    private static IResult Result(TvSummary? tv, string? error) => error switch
    {
        null => TypedResults.Ok(tv!),
        "agent-in-use" => TvProblems.AgentInUse(),
        "missing" => TypedResults.NotFound(),
        "too-many" => Results.Problem(
            statusCode: StatusCodes.Status409Conflict, title: "Sua conta já tem TVs demais sem computador. Remova alguma antes.",
            type: ProblemDetailsExtensions.TypeBase + "tv-too-many"),
        "not-the-same" => MergeRefused(error, "Só dá para juntar uma TV sem computador com a mesma TV em um computador."),
        TvsWithoutPcHandler.PhoneOutdated => MergeRefused(
            error, "Outra pessoa usa esta TV com uma versão anterior do app. Nada foi alterado."),
        TvsWithoutPcHandler.PersonRemoved => MergeRefused(
            error, "Alguém que usa esta TV pelo celular foi retirado da TV do computador. Deixe as duas com as mesmas pessoas e tente de novo."),
        // Tipo próprio: a tela não pode confundir esta recusa com o 409 de "computador já em uso".
        "unsupported" => Results.Problem(
            statusCode: StatusCodes.Status409Conflict, title: "Esta TV não suporta esses ajustes.",
            type: ProblemDetailsExtensions.TypeBase + "tv-light-settings-unsupported"),
        "invalid-packages" => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
        {
            ["restrictedBackgroundPackages"] = ["Escolha até 100 apps válidos, sem repetir e sem apps do sistema, do lançador, do teclado ou do controle remoto."],
        }),
        "invalid-focus-packages" => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>
        {
            ["focusPackages"] = ["Escolha até 50 apps válidos, sem repetir e sem apps do sistema, do lançador ou do teclado."],
        }),
        _ => ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]> { ["body"] = ["Dados da TV inválidos."] }),
    };
}
