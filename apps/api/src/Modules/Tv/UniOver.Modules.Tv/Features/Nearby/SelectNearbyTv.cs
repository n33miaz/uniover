using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>O computador e a TV, achada por ele na rede, que ele deve passar a controlar (o id opaco da procura).</summary>
internal sealed record SelectNearbyTvRequest(string? AgentSlug, string? TvId);

/// <summary>
/// <c>Status</c>: <c>ok</c> (o agente trocou de TV e reinicia para usá-la), <c>offline</c>, <c>unsupported</c> (agente
/// antigo), <c>not_found</c> (a TV não está mais na rede dele) ou <c>failed</c>.
/// </summary>
internal sealed record SelectNearbyTvResponse(string Status);

/// <summary>
/// Ao adicionar uma TV, qualquer TV que o computador achou na rede dele pode ser escolhida, não só a que ele já controla:
/// a API manda o id opaco ao agente (<c>tv.select.v1</c>) e ele passa a controlá-la. Só nos computadores que
/// a própria conta pareou (<see cref="TvLinkedAgents"/>) ou num compartilhado com ela e livre (<see cref="TvSharedPcs"/>), e nenhum
/// endereço passa por aqui.
/// </summary>
internal sealed class SelectNearbyTvHandler(
    TvDbContext db, ITvCommandSender sender, IAgentPresenceReader presence, ITvCommandAudit audit, ITvStateStore states, ManageTvsHandler tvs,
    TvLinkedAgents linked, SharedPcHolds holds, NearbyTvChoices choices, NearbyTvIds ids, TimeProvider time)
{
    /// <summary>O agente procura de novo na rede (até uns 8 s por placa) antes de trocar.</summary>
    public static readonly TimeSpan SelectTimeout = TimeSpan.FromSeconds(30);

    public const string NotFoundCode = "tv_not_found";

    public async Task<SelectNearbyTvResponse> SelectAsync(
        TvCommandOrigin origin, string agentSlug, string tvId, CancellationToken cancellationToken)
    {
        var info = presence.Get(agentSlug);
        if (info is null || !info.Connected)
        {
            return new SelectNearbyTvResponse("offline");
        }

        if (!info.Capabilities.Contains(TvCapabilities.SelectV1, StringComparer.Ordinal))
        {
            return new SelectNearbyTvResponse("unsupported");
        }

        if (await SwitchAsync(origin.UserId, agentSlug, tvId, ShortcutFamily.KindOf(info.Capabilities), cancellationToken) is not { } outcome)
        {
            return new SelectNearbyTvResponse("failed");
        }

        await audit.RecordAsync(
            CommandAuditEntry.Create(
                origin.UserId, agentSlug, TvCommandNames.Select, null, outcome.IsDelivered,
                outcome.IsDelivered ? null : outcome.ErrorCode ?? outcome.Status.ToString(),
                (int)outcome.Latency.TotalMilliseconds, origin.Client, time.GetUtcNow(), Guid.Empty),
            CancellationToken.None);
        if (outcome.IsDelivered)
        {
            return new SelectNearbyTvResponse("ok");
        }

        return new SelectNearbyTvResponse(IsNotFound(outcome) ? "not_found" : "failed");
    }

    /// <summary>
    /// The TV that the PC has is parked before the order leaves and takes the PC back only when the PC surely stayed, as in
    /// <see cref="OpenTvHandler"/>: the one chosen was not shared with who uses the former one. From then on whoever asked may leave.
    /// Null: nothing was sent.
    /// </summary>
    private async Task<TvSendOutcome?> SwitchAsync(
        Guid userId, string agentSlug, string tvId, string? formerKind, CancellationToken cancellationToken)
    {
        var (former, mayTake) = await FormerAsync(userId, agentSlug, cancellationToken);
        if (!mayTake)
        {
            return null;
        }

        var pc = new PcHandover(agentSlug, tvId, former, formerKind);
        var attempt = choices.Begin(agentSlug, userId);
        bool IsCurrent() => choices.IsCurrent(attempt);
        try
        {
            if (!await tvs.LeaveAsync(null, pc, userId, IsCurrent))
            {
                choices.Stayed(attempt);
                return null;
            }

            if (pc.Leaves is { } leaves)
            {
                choices.Leaves(attempt, leaves.Id);
            }

            var outcome = await sender.RequestAsync(agentSlug, TvMessages.Select(tvId), SelectTimeout, CancellationToken.None);
            if (SurelyStayed(outcome))
            {
                if (pc.Leaves is { } left)
                {
                    await tvs.TakePcAsync(left.Id, agentSlug, left.NearbyId, userId, IsCurrent);
                }

                choices.Stayed(attempt);
            }
            else
            {
                if (pc.Leaves is not null || former is null)
                {
                    // What the PC said may be about the TV it left.
                    states.Forget(agentSlug);
                }

                if (outcome.IsDelivered && !await ReturnedAsync(pc, userId, attempt))
                {
                    await ids.SwitchedAsync(attempt, former is not null && pc.Leaves is null ? former.Id : null, tvId);
                }
            }

            if (pc.Leaves is not null)
            {
                await tvs.AlignAfterSwitchAsync(agentSlug);
            }

            return outcome;
        }
        finally
        {
            choices.Forget(attempt);
        }
    }

    /// <summary>
    /// The saved TV of the PC, with the id that the last search of the account gave to it when the record has none. Not <c>MayTake</c>: it
    /// was registered after the PC was found free, and only the account that paired a PC takes it from its TV.
    /// </summary>
    private async Task<(FormerTv? Former, bool MayTake)> FormerAsync(Guid userId, string agentSlug, CancellationToken cancellationToken)
    {
        if (await ReadAsync() is not { } former)
        {
            return (null, true);
        }

        if (!await linked.IsLinkedAsync(userId, agentSlug, cancellationToken))
        {
            return (null, false);
        }

        if (former.NearbyId is null && choices.Of(agentSlug, userId) is not null)
        {
            await ids.RegisteredAsync(former.Id, agentSlug, userId);
            former = await ReadAsync();
        }

        return (former, true);

        Task<FormerTv?> ReadAsync() => db.Tvs.AsNoTracking().Where(t => t.AgentSlug == agentSlug)
            .Select(t => new FormerTv(t.Id, t.NearbyId)).SingleOrDefaultAsync(cancellationToken);
    }

    /// <summary>The PC had no TV, or one that was parked meanwhile, and confirmed that it is on a TV that it left before: that one has it again.</summary>
    private async Task<bool> ReturnedAsync(PcHandover pc, Guid userId, NearbyTvChoices.Attempt attempt)
    {
        if (pc.Leaves is not null)
        {
            return false;
        }

        var parked = await db.Tvs.AsNoTracking()
            .Where(t => t.AgentSlug == null && t.ParkedOn == pc.AgentSlug && t.NearbyId == pc.NearbyId && t.OwnerId == userId)
            .OrderByDescending(t => t.UpdatedAt).Select(t => (Guid?)t.Id).FirstOrDefaultAsync(CancellationToken.None);
        if (parked is not { } id || !await tvs.TakePcAsync(id, pc.AgentSlug, pc.NearbyId, userId, () => choices.IsCurrent(attempt)))
        {
            return false;
        }

        choices.Switched(attempt, pc.NearbyId);
        choices.Settle(pc.AgentSlug);
        holds.End(pc.AgentSlug);
        await tvs.AlignAfterSwitchAsync(pc.AgentSlug);
        return true;
    }

    internal static bool IsNotFound(TvSendOutcome outcome) => string.Equals(outcome.ErrorCode, NotFoundCode, StringComparison.Ordinal);

    /// <summary>
    /// The PC said that it did not find the TV, or the gateway refused the order before it left. Not <c>agent_offline</c>, which is also
    /// the code of a connection lost after the order left. A code of the gateway does not count when it comes from the PC.
    /// </summary>
    internal static bool SurelyStayed(TvSendOutcome outcome) => outcome.Status == TvSendStatus.CommandFailed
        ? IsNotFound(outcome)
        : outcome.ErrorCode is AgentErrors.StalledCode or AgentErrors.InvalidMessageCode;
}

internal static class SelectNearbyTvEndpoint
{
    public static void MapSelectNearbyTv(this IEndpointRouteBuilder group) =>
        group.MapPost("/tvs/nearby/select", SelectAsync).RequireAuthorization(TvAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<SelectNearbyTvResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> SelectAsync(
        SelectNearbyTvRequest request, ICurrentUser current, HttpContext http, SelectNearbyTvHandler handler,
        TvLinkedAgents linked, TvSharedPcs sharedPcs, SharedPcHolds holds, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        if (!BindAgentValidator.IsPlausibleSlug(request.AgentSlug))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: BindAgentValidator.AgentRefused);
        }

        // Só o id opaco da procura: um endereço ou MAC nunca chega ao agente por aqui.
        if (request.TvId is null || !NearbyTvIds.OpaqueId().IsMatch(request.TvId))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: "TV inválida.");
        }

        var slug = request.AgentSlug!;
        var before = holds.Of(slug);
        if (!await linked.IsLinkedAsync(origin.UserId, slug, cancellationToken))
        {
            // Trocar a TV de um PC a tira de todos que a usam: só um PC livre, conferido aqui, logo antes de o comando sair.
            (var access, before) = await sharedPcs.TryHoldAsync(origin.UserId, slug, cancellationToken);
            switch (access)
            {
                // Um PC que a conta não pareou nem recebeu: a mesma resposta de um PC que não existe, sem nada chegar ao agente.
                case SharedPcAccess.None:
                    return Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "PC não encontrado.");
                case SharedPcAccess.InUse:
                    return TvProblems.AgentInUse();
            }
        }

        // Marcado antes de sair: se a resposta se perder, o agente pode ter trocado de TV mesmo assim.
        var chosen = holds.Choose(slug, origin.UserId);
        var result = await handler.SelectAsync(origin, slug, request.TvId, cancellationToken);
        // Not over a later choice: in doubt no saved TV has the PC, and the hold is what says that it is in use.
        if (result.Status is "offline" or "unsupported" or "not_found" && ReferenceEquals(holds.Of(slug), chosen))
        {
            holds.Restore(slug, origin.UserId, before);
        }

        return TypedResults.Ok(result);
    }
}
