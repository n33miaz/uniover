using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Features.Presence;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <param name="EvenIfInUse">The person was told that somebody else is using the other TV, and goes on.</param>
internal sealed record OpenTvRequest(bool? EvenIfInUse = null);

/// <summary>
/// <c>Status</c>: <c>ok</c> (<c>TvId</c> is the record to use now), <c>unlinked</c> (no PC of the account is known to have this TV),
/// <c>offline</c>, <c>unsupported</c> (old agent), <c>in_use</c> (somebody else uses <c>InUseTv</c>, the TV that the PC has now),
/// <c>not_found</c> (the PC does not find this TV now) or <c>failed</c> (trying again is safe). <c>Pc</c> is the name of the PC.
/// </summary>
internal sealed record OpenTvResponse(string Status, Guid? TvId = null, string? Pc = null, string? InUseTv = null);

/// <summary>
/// Puts a TV of the account on the PC that is known to have it, with the permission that exists and no new question to anybody: the PC that
/// proved to be on the TV of the phone (ADR 0062) or the one that left this TV for another. Only a PC that the account paired is switched,
/// since the TV of a PC belongs to who paired it (ADR 0043) and the switch takes the other TV from everybody who uses it (ADR 0061).
/// </summary>
internal sealed class OpenTvHandler(
    TvDbContext db, TvSharedPcs pcs, IAgentPresenceReader presence, TvSelectionService selection, NearbyTvsHandler nearby, NearbyTvIds ids,
    NearbyTvChoices choices, ITvCommandSender sender, ITvStateStore states, ManageTvsHandler tvs, SharedPcHolds holds, TvPageTouches touches,
    ITvCommandAudit audit, TimeProvider time, IOptions<TvModuleOptions> options)
{
    private const string Ok = "ok";
    private const string Failed = "failed";

    /// <summary>
    /// The PC, by its slug and its name, and the id it gives to the TV, which never goes to a log, the trail or the answer. Not
    /// <c>IsOwn</c>: the PC was only shared with the account.
    /// </summary>
    private sealed record Way(string Slug, string? NearbyId, string Name, bool IsOwn);

    public async Task<OpenTvResponse> OpenAsync(TvCommandOrigin origin, Guid tvId, bool evenIfInUse, CancellationToken cancellationToken)
    {
        var unlinked = new OpenTvResponse("unlinked");
        if (await FindWayAsync(origin.UserId, tvId, cancellationToken) is not { } way)
        {
            return unlinked;
        }

        var answer = new OpenTvResponse(Failed, Pc: way.Name);
        if (presence.Get(way.Slug) is not { Connected: true } info || !info.Capabilities.Contains(TvCapabilities.SelectV1, StringComparer.Ordinal))
        {
            return answer with { Status = presence.Get(way.Slug)?.Connected == true ? "unsupported" : "offline" };
        }

        var former = await OnPcAsync(way.Slug, cancellationToken);
        if (former is { NearbyId: null } unknown && unknown.Id != tvId && way.IsOwn && (former = await LearnAsync(origin, unknown, cancellationToken)) is null)
        {
            return answer;
        }

        if (former is not null && (former.Id == tvId || former.NearbyId == way.NearbyId))
        {
            return await selection.ResolveAsync(origin.UserId, former.Id, cancellationToken) is null
                ? unlinked
                : answer with { Status = Ok, TvId = former.Id };
        }

        if (!way.IsOwn || way.NearbyId is null)
        {
            return unlinked;
        }

        if (former is not null && !evenIfInUse && await IsUsedByOthersAsync(former.Id, origin.UserId, cancellationToken))
        {
            return answer with { Status = "in_use", InUseTv = former.Name };
        }

        var status = await SwitchAsync(
            origin, tvId, new PcHandover(
                way.Slug, way.NearbyId, former is null ? null : new FormerTv(former.Id, former.NearbyId!), ShortcutFamily.KindOf(info.Capabilities)));
        return answer with { Status = status, TvId = status == Ok ? tvId : null };
    }

    /// <summary>
    /// Only PCs that still reach the account count, so nothing is told about any other. A connected one goes first, then one of its own,
    /// then the one proven last.
    /// </summary>
    private async Task<Way?> FindWayAsync(Guid userId, Guid tvId, CancellationToken cancellationToken)
    {
        if (await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == tvId, cancellationToken) is not { } tv)
        {
            return null;
        }

        // The PC it has is the only way. Without one: the proven links, and then the PC that left it.
        var proven = tv.AgentSlug is not null ? [] : await db.TvPhoneAccess.AsNoTracking()
            .Where(a => a.TvId == tvId && a.OwnerId == userId && a.ProvenAt != null && a.DropAt == null)
            .OrderByDescending(a => a.ProvenAt).ToListAsync(cancellationToken);
        var known = proven.Select(a => (Slug: a.AgentSlug, NearbyId: (string?)a.NearbyId)).Append((Slug: tv.AgentSlug ?? tv.ParkedOn!, tv.NearbyId));
        var (own, shared) = await pcs.ListWithOwnAsync(userId, cancellationToken);
        var reached = own.Select(pc => (Pc: pc, IsOwn: true)).Concat(shared.Select(pc => (Pc: pc, IsOwn: false))).ToList();
        return known.SelectMany(k => reached.Where(r => r.Pc.Slug == k.Slug).Select(r => new Way(k.Slug, k.NearbyId, r.Pc.Name, r.IsOwn)))
            .OrderByDescending(way => presence.Get(way.Slug)?.Connected == true).ThenByDescending(way => way.IsOwn)
            .FirstOrDefault();
    }

    private Task<ConfiguredTv?> OnPcAsync(string slug, CancellationToken cancellationToken) =>
        db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.AgentSlug == slug, cancellationToken);

    /// <summary>
    /// Nobody knows which TV the PC has, and without it that TV could not come back: the PC is asked, before it leaves. Null when it did
    /// not say, which is also what happens while that TV does not answer on the network.
    /// </summary>
    private async Task<ConfiguredTv?> LearnAsync(TvCommandOrigin origin, ConfiguredTv former, CancellationToken cancellationToken)
    {
        if ((await nearby.SearchAsync(origin, former.AgentSlug, cancellationToken)).Status != Ok)
        {
            return null;
        }

        await ids.RegisteredAsync(former.Id, former.AgentSlug, origin.UserId);
        return await OnPcAsync(former.AgentSlug, cancellationToken) is { NearbyId: not null } learned && learned.Id == former.Id ? learned : null;
    }

    /// <summary>Another account commanded the TV, and it obeyed, or touched its page, in the last minutes. Who asks never counts.</summary>
    private async Task<bool> IsUsedByOthersAsync(Guid tvId, Guid userId, CancellationToken cancellationToken)
    {
        var since = time.GetUtcNow() - options.Value.InUse;
        return touches.AnyByOthers(tvId, userId, since)
            || await db.CommandAudit.AnyAsync(
                c => c.TvId == tvId && c.UserId != userId && c.Ok && c.OccurredAt >= since && JoinedTvs.Answers.Contains(c.Command), cancellationToken);
    }

    /// <summary>
    /// From here on the page may go away: the PC answers anyway, and its TV has to be written. The TV it had is parked before the order
    /// leaves and takes the PC back only when the PC surely stayed. In doubt no TV has the PC, and either of them can be opened again.
    /// </summary>
    private async Task<string> SwitchAsync(TvCommandOrigin origin, Guid tvId, PcHandover pc)
    {
        var attempt = choices.Begin(pc.AgentSlug, origin.UserId);
        var before = holds.Of(pc.AgentSlug);
        bool IsCurrent() => choices.IsCurrent(attempt);
        void Stayed()
        {
            if (IsCurrent())
            {
                holds.Restore(pc.AgentSlug, origin.UserId, before);
            }

            choices.Stayed(attempt);
        }

        try
        {
            // From the next step on no TV has the PC, which would look free to who it is shared with.
            holds.Choose(pc.AgentSlug, origin.UserId);
            if (!await tvs.LeaveAsync(tvId, pc, origin.UserId, IsCurrent))
            {
                Stayed();
                return Failed;
            }

            var outcome = await sender.RequestAsync(
                pc.AgentSlug, TvMessages.Select(pc.NearbyId), SelectNearbyTvHandler.SelectTimeout, CancellationToken.None);
            var status = SelectNearbyTvHandler.IsNotFound(outcome) ? "not_found" : Failed;
            if (SurelyStayed(outcome))
            {
                if (pc.Former is { } former)
                {
                    await tvs.TakePcAsync(former.Id, pc.AgentSlug, former.NearbyId, origin.UserId, IsCurrent);
                }

                Stayed();
            }
            else
            {
                // What the PC said may be about the TV it left.
                states.Forget(pc.AgentSlug);
                if (outcome.IsDelivered && await tvs.TakePcAsync(tvId, pc.AgentSlug, pc.NearbyId, origin.UserId, IsCurrent))
                {
                    choices.Switched(attempt, pc.NearbyId);
                    holds.End(pc.AgentSlug);
                    status = Ok;
                }
            }

            await tvs.AlignAfterSwitchAsync(pc.AgentSlug);
            await audit.RecordAsync(
                CommandAuditEntry.Create(
                    origin.UserId, pc.AgentSlug, TvCommandNames.Select, null, outcome.IsDelivered,
                    outcome.IsDelivered ? null : outcome.ErrorCode ?? outcome.Status.ToString(), (int)outcome.Latency.TotalMilliseconds,
                    origin.Client, time.GetUtcNow(), tvId),
                CancellationToken.None);
            return status;
        }
        finally
        {
            choices.Forget(attempt);
        }
    }

    /// <summary>
    /// The PC said that it did not find the TV, or the gateway refused the order before it left. Not <c>agent_offline</c>, which is also
    /// the code of a connection lost after the order left. A code of the gateway does not count when it comes from the PC.
    /// </summary>
    private static bool SurelyStayed(TvSendOutcome outcome) => outcome.Status == TvSendStatus.CommandFailed
        ? SelectNearbyTvHandler.IsNotFound(outcome)
        : outcome.ErrorCode is AgentErrors.StalledCode or AgentErrors.InvalidMessageCode;
}

internal static class OpenTvEndpoint
{
    public static void MapOpenTv(this IEndpointRouteBuilder group) =>
        group.MapPost("/tvs/{id:guid}/open", OpenAsync).RequireTvOwner()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<OpenTvResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> OpenAsync(
        Guid id, OpenTvRequest? request, ICurrentUser current, HttpContext http, OpenTvHandler handler, CancellationToken cancellationToken) =>
        TvHttp.OriginOf(current, http) is { } origin
            ? TypedResults.Ok(await handler.OpenAsync(origin, id, request?.EvenIfInUse == true, cancellationToken))
            : TvProblems.Unauthenticated();
}
