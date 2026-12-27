using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Climate.Persistence;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Climate.Features;

/// <summary>Units of one holder that an account may use. The calls to the maker always go through the connection of the holder.</summary>
/// <param name="Received">What the holder shares with the account; null when the account is the holder.</param>
internal sealed record ClimateReach(Guid HolderId, IReadOnlyList<ReceivedAccess>? Received = null)
{
    public bool IsOwn => Received is null;

    public bool Covers(Guid unitId, DateTimeOffset now) => IsOwn || Of(unitId).Any(r => r.Until is not { } until || now < until);

    public ClimateUnitResponse Describe(KnownUnit unit)
    {
        var answer = unit.ToResponse();
        if (IsOwn)
        {
            return answer;
        }

        var ends = Of(unit.Id).Select(r => r.Until).ToList();
        return answer with { Until = ends.Contains(null) ? null : ends.Max(), SharedBy = HolderId };
    }

    private IEnumerable<ReceivedAccess> Of(Guid unitId) => Received!.Where(r => r.ItemId is null || r.ItemId == unitId);
}

/// <summary>
/// Whose units an account reaches: its own, with the permission stored in it, and the ones it receives. Asked at each check and answered
/// from the memory of the permissions, so it adds no query.
/// </summary>
internal sealed class ClimateFamily(IAccessGrants grants, IFamilyAccess family)
{
    public Task<bool> HoldsAsync(Guid userId, CancellationToken cancellationToken) =>
        grants.HasOwnAsync(userId, ClimateAccess.Module, cancellationToken);

    /// <summary>One for each holder, the account itself first.</summary>
    public async Task<IReadOnlyList<ClimateReach>> OfAsync(Guid userId, CancellationToken cancellationToken)
    {
        var received = (await family.ReceivedAsync(userId, ClimateAccess.Module, cancellationToken))
            .GroupBy(r => r.HolderId)
            .Select(g => new ClimateReach(g.Key, [.. g]));
        return await HoldsAsync(userId, cancellationToken) ? [new ClimateReach(userId), .. received] : [.. received];
    }
}

/// <summary>The routes of the connection belong to who holds it: for who only receives units, it does not exist.</summary>
internal sealed class ClimateHolderFilter(ClimateFamily family, ICurrentUser current) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next) =>
        current.UserId is { } userId && !await family.HoldsAsync(userId, context.HttpContext.RequestAborted)
            ? ClimateProblems.NoConnection()
            : await next(context);
}

/// <summary>The units a holder can give, each one by the id used here and the name it has at the maker.</summary>
internal sealed class ClimateThings(ClimateDbContext db, ClimateAccounts accounts, ClimateService climate) : IShareableThings
{
    public string ModulePermission => ClimateAccess.Module;

    public async Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default)
    {
        var units = await NamedAsync(holderId, cancellationToken);
        if (accounts.Of(holderId).Connection == ClimateConnections.None && (units.Count == 0 || units.Any(u => u.Name is null)))
        {
            // Nobody opened the units since the process started, and the names stored do not tell all of them.
            await climate.ReadHolderAsync(holderId, cancellationToken);
            units = await NamedAsync(holderId, cancellationToken);
        }

        return [.. units.Where(u => u.Name is not null).Select(u => new ShareableThing(u.Id, u.Name!))];
    }

    private async Task<List<ClimateUnitId>> NamedAsync(Guid holderId, CancellationToken cancellationToken)
    {
        var units = await db.Units.AsNoTracking().Where(u => u.UserId == holderId).OrderBy(u => u.Id).ToListAsync(cancellationToken);
        ClimateEnergy.KeepNames(accounts.Of(holderId), units);
        return units;
    }
}
