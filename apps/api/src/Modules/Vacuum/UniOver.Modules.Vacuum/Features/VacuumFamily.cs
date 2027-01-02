using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Persistence;

namespace UniOver.Modules.Vacuum.Features;

/// <summary>Whose robots an account reaches: its own, with the permission stored in it, and the ones it receives.</summary>
internal sealed class VacuumFamily(IAccessGrants grants, IFamilyAccess family, IOptions<VacuumModuleOptions> options)
{
    public Task<bool> HoldsAsync(Guid userId, CancellationToken cancellationToken) =>
        grants.HasOwnAsync(userId, VacuumAccess.Module, cancellationToken);

    /// <summary>What is in force now; nothing with the family off.</summary>
    public async Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(Guid userId, CancellationToken cancellationToken) =>
        options.Value.Family ? await family.ReceivedAsync(userId, VacuumAccess.Module, cancellationToken) : [];
}

/// <summary>The routes of the holder: for who has no robot of its own, the one it names does not exist.</summary>
internal sealed class VacuumHolderFilter(VacuumFamily family, ICurrentUser current) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next) =>
        current.UserId is { } userId && !await family.HoldsAsync(userId, context.HttpContext.RequestAborted)
            ? Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Robô não encontrado.")
            : await next(context);
}

/// <summary>The robots a holder can give.</summary>
internal sealed class VacuumThings(VacuumDbContext db) : IShareableThings
{
    public string ModulePermission => VacuumAccess.Module;

    public async Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
        await db.Robots.AsNoTracking()
            .Where(r => r.OwnerId == holderId)
            .OrderBy(r => r.CreatedAt).ThenBy(r => r.Id)
            .Select(r => new ShareableThing(r.Id, r.Name))
            .ToListAsync(cancellationToken);
}
