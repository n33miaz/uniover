using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>
/// Marks a route by which who chose another TV for a PC goes on to connect it. The app names the record that the PC had, which becomes
/// the one of the chosen TV. Such a route also gets a TV that the request names and that has no PC yet, and calls
/// <see cref="NearbyTvReplacement.ConnectAsync"/> once the request is valid.
/// </summary>
[AttributeUsage(AttributeTargets.Method)]
internal sealed class ConnectsChosenTvAttribute : Attribute;

/// <summary>
/// The owner replaces the TV of a PC and keeps its record. The PC left that record when the other TV was chosen
/// (<see cref="SelectNearbyTvHandler"/>) and it takes the PC only here: by an act of who chose, on a PC that account paired, after the PC
/// confirmed the switch and while no other TV has it.
/// </summary>
internal sealed class NearbyTvReplacement(
    TvDbContext db, ManageTvsHandler tvs, NearbyTvChoices choices, SharedPcHolds holds, TvSelectionService selections,
    ITvCurrentSelection selection, ITvCommandAudit audit, TimeProvider time)
{
    /// <summary>Gives the PC to the TV of the request when it has none. Null: the TV has a PC and the route goes on.</summary>
    public async Task<IResult?> ConnectAsync(TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        var tv = selection.Current;
        if (!tv.IsAppOnly)
        {
            return null;
        }

        await TakeAsync(origin, tv.Id, cancellationToken);
        // Read again whatever happened: another request of the same person may have done it.
        if (await selections.ResolveAsync(origin.UserId, tv.Id, cancellationToken) is not { } current)
        {
            return TvProblems.NotFound(null);
        }

        selection.Set(current);
        return current.IsAppOnly ? TvProblems.Fail(current.WithoutPc) : null;
    }

    private async Task TakeAsync(TvCommandOrigin origin, Guid tvId, CancellationToken cancellationToken)
    {
        var userId = origin.UserId;
        var slug = await db.Tvs.Where(t => t.Id == tvId && t.AgentSlug == null).Select(t => t.ParkedOn).SingleOrDefaultAsync(cancellationToken);
        if (slug is null || choices.ReplacementOf(slug, userId, tvId) is not { } chosen
            || !await tvs.TakePcAsync(tvId, slug, chosen, userId, () => choices.ReplacementOf(slug, userId, tvId) == chosen))
        {
            return;
        }

        choices.Settle(slug);
        holds.End(slug);
        await tvs.AlignAfterSwitchAsync(slug);
        await audit.RecordAsync(
            CommandAuditEntry.Create(
                userId, slug, TvCommandNames.ConfigBind, slug, ok: true, errorCode: null, latencyMs: null, origin.Client, time.GetUtcNow(), tvId),
            CancellationToken.None);
    }
}

internal static class NearbyTvReplacementRoutes
{
    public static RouteHandlerBuilder ConnectChosenTv(this RouteHandlerBuilder route) => route.WithMetadata(new ConnectsChosenTvAttribute());
}
