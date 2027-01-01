using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.SessionEnds;

/// <summary>The kind of device with the most ends of a reason.</summary>
internal sealed record SessionEndDevice(string Browser, string Platform, string Installed, long Count);

internal sealed record SessionEndRank(string Reason, long Count, SessionEndDevice Top);

/// <summary>
/// The last <c>Days</c> days, today included. <c>Reasons</c> is the ranking and <c>Total</c> its sum. Three reasons stay out of both:
/// <c>NoCookie</c> includes who never signed in, <c>SignOuts</c> was asked by the person, and <c>Repeated</c> is a session that had
/// already been counted with the reason that ended it.
/// </summary>
internal sealed record SessionEndsPeriod(
    int Days, long Total, IReadOnlyList<SessionEndRank> Reasons, long NoCookie, long SignOuts, long Repeated);

internal sealed record SessionEndsResponse(int RetentionDays, IReadOnlyList<SessionEndsPeriod> Windows);

internal sealed class SessionEndsHandler(IdentityDbContext db, IOptions<IdentityModuleOptions> options, TimeProvider time)
{
    public const int ShortDays = 7;
    public const int LongDays = 30;

    public async Task<SessionEndsResponse> HandleAsync(CancellationToken cancellationToken)
    {
        var today = DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        var since = today.AddDays(1 - LongDays);
        var rows = await db.SessionEnds.AsNoTracking().Where(e => e.Day >= since).ToListAsync(cancellationToken);
        return new SessionEndsResponse(
            options.Value.SessionEnds.RetentionDays, [Rank(rows, ShortDays, today), Rank(rows, LongDays, today)]);
    }

    internal static SessionEndsPeriod Rank(IReadOnlyCollection<SessionEndCount> rows, int days, DateOnly today)
    {
        var since = today.AddDays(1 - days);
        var inside = rows.Where(r => r.Day >= since).ToList();
        long Sum(string reason) => inside.Where(r => r.Reason == reason).Sum(r => r.Count);

        var reasons = inside
            .Where(r => r.Reason is not (SessionEndReasons.NoCookie or RevokeReasons.Logout or RevokeReasons.Reuse))
            .GroupBy(r => r.Reason, StringComparer.Ordinal)
            .Select(g => new SessionEndRank(g.Key, g.Sum(r => r.Count), TopDevice(g)))
            .OrderByDescending(r => r.Count).ThenBy(r => r.Reason, StringComparer.Ordinal)
            .ToList();
        return new SessionEndsPeriod(
            days, reasons.Sum(r => r.Count), reasons, Sum(SessionEndReasons.NoCookie), Sum(RevokeReasons.Logout), Sum(RevokeReasons.Reuse));
    }

    private static SessionEndDevice TopDevice(IEnumerable<SessionEndCount> rows) =>
        rows.GroupBy(r => (r.Browser, r.Platform, r.Installed))
            .Select(g => new SessionEndDevice(g.Key.Browser, g.Key.Platform, g.Key.Installed, g.Sum(r => r.Count)))
            .OrderByDescending(d => d.Count)
            .ThenBy(d => d.Platform, StringComparer.Ordinal)
            .ThenBy(d => d.Browser, StringComparer.Ordinal)
            .ThenBy(d => d.Installed, StringComparer.Ordinal)
            .First();
}

internal static class SessionEndsEndpoint
{
    public static void MapSessionEnds(this IEndpointRouteBuilder group) =>
        group.MapGet("/session-ends", async (SessionEndsHandler handler, CancellationToken cancellationToken) =>
                TypedResults.Ok(await handler.HandleAsync(cancellationToken)))
            .RequireAuthorization(UniOverAuth.OwnerPolicy)
            .Produces<SessionEndsResponse>().ProducesProblem(401).ProducesProblem(403)
            // Read only by the system screen; it enters the published contract with the next change of the contract files.
            .ExcludeFromDescription();
}
