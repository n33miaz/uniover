using Microsoft.AspNetCore.Builder;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>
/// Marks a route by which who chose another TV for a PC goes on to connect it. The app names the record that the PC had, which becomes
/// the one of the chosen TV.
/// </summary>
[AttributeUsage(AttributeTargets.Method)]
internal sealed class ConnectsChosenTvAttribute : Attribute;

/// <summary>
/// The owner replaces the TV of a PC and keeps its record. The PC left that record when the other TV was chosen
/// (<see cref="SelectNearbyTvHandler"/>) and it takes the PC only here: by an act of who chose, on a PC that account paired, after the PC
/// confirmed the switch and while no other TV has it.
/// </summary>
internal sealed class NearbyTvReplacement(TvDbContext db, ManageTvsHandler tvs, NearbyTvChoices choices, SharedPcHolds holds)
{
    public async Task TakeAsync(Guid userId, Guid tvId, CancellationToken cancellationToken)
    {
        var slug = await db.Tvs.Where(t => t.Id == tvId && t.AgentSlug == null).Select(t => t.ParkedOn).SingleOrDefaultAsync(cancellationToken);
        if (slug is null || choices.ReplacementOf(slug, userId, tvId) is not { } chosen
            || !await tvs.TakePcAsync(tvId, slug, chosen, userId, () => choices.ReplacementOf(slug, userId, tvId) == chosen))
        {
            return;
        }

        choices.Settle(slug);
        holds.End(slug);
        await tvs.AlignAfterSwitchAsync(slug);
    }
}

internal static class NearbyTvReplacementRoutes
{
    public static RouteHandlerBuilder ConnectChosenTv(this RouteHandlerBuilder route) => route.WithMetadata(new ConnectsChosenTvAttribute());
}
