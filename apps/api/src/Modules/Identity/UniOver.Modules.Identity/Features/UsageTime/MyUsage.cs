using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Households;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Identity.Features.UsageTime;

/// <summary>Someone who manages the account: only the id and the name.</summary>
/// <param name="Role"><c>owner</c> or <c>people-manager</c>.</param>
internal sealed record UsageManager(Guid Id, string DisplayName, string Role);

/// <summary>What each account can always know about itself: the same numbers who manages it sees.</summary>
/// <param name="Measured">The codes of everything that is measured about the account; the texts live in the screen.</param>
/// <param name="ManagedBy">Who sees this and can change the limits. Empty for the owner.</param>
/// <param name="Families">The families of other people the account is in, each with what its head sees of it.</param>
internal sealed record MyUsageResponse(
    IReadOnlyList<string> Measured,
    IReadOnlyList<UsageManager> ManagedBy,
    string TimeZone,
    DateTimeOffset? LastActivityAt,
    IReadOnlyList<ModuleUsage> Modules,
    IReadOnlyList<UsedDevice> Devices,
    IReadOnlyList<MyFamilyUsage> Families);

internal sealed class MyUsageHandler(
    IdentityDbContext db, UsageTimeReader reader, MemberUsageReader families, IEnumerable<IPersonUsageSource> counts,
    IEnumerable<IUsageTimeSource> times, TimeProvider time)
{
    public async Task<MyUsageResponse?> HandleAsync(Guid userId, CancellationToken cancellationToken)
    {
        var account = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (account is null)
        {
            return null;
        }

        var managers = new List<UsageManager>();
        if (account.Role != AccountRoles.Owner)
        {
            // An administrator is not managed by the others.
            managers = await db.Users.AsNoTracking()
                .Where(u => u.Role == AccountRoles.Owner
                    || (account.PeopleManagerSince == null && u.PeopleManagerSince != null && u.DisabledAt == null && u.PausedAt == null))
                .OrderByDescending(u => u.Role).ThenBy(u => u.CreatedAt)
                .Select(u => new UsageManager(u.Id, u.DisplayName, u.Role == AccountRoles.Owner ? AccountRoles.Owner : "people-manager"))
                .ToListAsync(cancellationToken);
        }

        var usage = await reader.DescribeAsync(userId, time.GetUtcNow(), cancellationToken);
        return new MyUsageResponse(
            Measured(), managers, usage.TimeZone, usage.LastActivityAt, usage.Modules, usage.Devices,
            await families.OfMemberAsync(userId, cancellationToken));
    }

    /// <summary>What the two panels of people show, from the sources that are really there.</summary>
    private IReadOnlyList<string> Measured() =>
    [
        "last-access",
        "active-sessions",
        "home",
        .. counts.Select(c => c.Key).Order(StringComparer.Ordinal),
        .. times.Select(t => "time." + t.ModulePermission).Order(StringComparer.Ordinal),
        "last-activity",
        "devices",
        "limits",
    ];
}

internal static class MyUsageEndpoint
{
    public static void MapMyUsage(this IEndpointRouteBuilder group) =>
        group.MapGet("/me/usage", HandleAsync)
            .RequireAuthorization(IdentityAuth.ActiveAccountSessionPolicy)
            .Produces<MyUsageResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

    private static async Task<IResult> HandleAsync(ICurrentUser current, MyUsageHandler handler, CancellationToken cancellationToken) =>
        current.UserId is { } userId && await handler.HandleAsync(userId, cancellationToken) is { } usage
            ? TypedResults.Ok(usage)
            : IdentityProblems.Unauthenticated();
}
