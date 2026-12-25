using System.Buffers.Text;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Sharing;

/// <summary>The only answer that carries the secret.</summary>
internal sealed record TvShareLinkCreated(Guid Id, string Secret, DateTimeOffset ExpiresAt);

internal sealed record TvShareLinkSummary(Guid Id, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt);

internal sealed record TvShareLinkList(IReadOnlyList<TvShareLinkSummary> Items);

internal sealed record AcceptTvShareLinkRequest(string? Secret);

internal sealed record TvShareAccepted(Guid TvId, string Name);

/// <summary>
/// The owner of a TV gives it to another account by a single-use link that the other person opens signed in and accepts
/// (ADR 0043, step e). Neither side is shown a list of accounts, and a link that cannot be accepted never says why.
/// </summary>
internal sealed class TvShareLinksHandler(
    TvDbContext db, ITvOwnership ownership, ITvCommandAudit audit, IAccountRoleDirectory roles, IAccountDirectory accounts, TimeProvider time,
    IOptions<TvModuleOptions> options)
{
    private const int SecretBytes = 32;

    /// <summary>No link and <c>full</c> when the TV has as many live links as allowed; no link and not full when the TV is gone.</summary>
    public async Task<(TvShareLinkCreated? Link, bool Full)> CreateAsync(Guid tvId, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // The row of the TV serializes the count, and keeps the TV from being deleted in the middle.
        if (!await TvRowLock.TryLockAsync(db, tvId, cancellationToken))
        {
            return (null, false);
        }

        var now = time.GetUtcNow();
        if (await Live(tvId, now).CountAsync(cancellationToken) >= options.Value.MaxShareLinksPerTv)
        {
            return (null, true);
        }

        var bytes = RandomNumberGenerator.GetBytes(SecretBytes);
        var link = TvShareLink.Create(tvId, origin.UserId, SHA256.HashData(bytes), now, options.Value.ShareLinkLifetime);
        db.TvShareLinks.Add(link);
        await RecordAsync(TvCommandNames.ShareCreate, link.Id, tvId, origin, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return (new TvShareLinkCreated(link.Id, Base64Url.EncodeToString(bytes), link.ExpiresAt), false);
    }

    /// <summary>The links that can still be accepted, newest first.</summary>
    public async Task<TvShareLinkList> ListAsync(Guid tvId, CancellationToken cancellationToken) =>
        new(await Live(tvId, time.GetUtcNow()).AsNoTracking()
            .OrderByDescending(l => l.CreatedAt).ThenByDescending(l => l.Id)
            .Select(l => new TvShareLinkSummary(l.Id, l.CreatedAt, l.ExpiresAt))
            .ToListAsync(cancellationToken));

    /// <summary>False when this TV has no such link. Revoking a link that is over changes nothing.</summary>
    public async Task<bool> RevokeAsync(Guid tvId, Guid linkId, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        if (!await db.TvShareLinks.AnyAsync(l => l.Id == linkId && l.TvId == tvId, cancellationToken))
        {
            return false;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var now = time.GetUtcNow();
        var revoked = await db.TvShareLinks
            .Where(l => l.Id == linkId && l.UsedAt == null && l.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(l => l.RevokedAt, now), cancellationToken);
        if (revoked == 1)
        {
            await RecordAsync(TvCommandNames.ShareRevoke, linkId, tvId, origin, now, cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        return true;
    }

    /// <summary>
    /// Makes the account a member of the TV and uses the link up, or answers null for every link that cannot be accepted. The
    /// link and the membership change in one transaction, under the lock of every change of membership.
    /// </summary>
    public async Task<TvShareAccepted?> AcceptAsync(string? secret, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        if (HashOf(secret) is not { } hash)
        {
            return null;
        }

        var userId = origin.UserId;
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);

        var link = await db.TvShareLinks.AsNoTracking().SingleOrDefaultAsync(l => l.SecretHash == hash, cancellationToken);
        if (link is null || link.CreatedBy == userId || !await ownership.OwnsAsync(link.CreatedBy, link.TvId, cancellationToken))
        {
            return null;
        }

        // An account that was revoked, or no longer uses the module, brings nobody in. A paused one does: it comes back with what it had.
        if (!await StillUsesTheTvAsync(link.CreatedBy, cancellationToken))
        {
            return null;
        }

        var tv = await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == link.TvId, cancellationToken);
        if (tv is null)
        {
            return null;
        }

        // Taking the account out of the TV is newer than this link and wins. The link stays valid for anybody else.
        if (await db.TvMemberRemovals.AsNoTracking().AnyAsync(
            r => r.TvId == tv.Id && r.UserId == userId && r.RemovedAt >= link.CreatedAt, cancellationToken))
        {
            return null;
        }

        // Read after the wait for the lock: a link that expired meanwhile is not accepted.
        var now = time.GetUtcNow();
        var claimed = await db.TvShareLinks
            .Where(l => l.Id == link.Id && l.UsedAt == null && l.RevokedAt == null && l.ExpiresAt > now)
            .ExecuteUpdateAsync(set => set.SetProperty(l => l.UsedAt, now).SetProperty(l => l.UsedBy, userId), cancellationToken);
        if (claimed != 1)
        {
            return null;
        }

        if (!await db.TvMembers.AnyAsync(m => m.TvId == tv.Id && m.UserId == userId, cancellationToken))
        {
            var member = TvMember.Create(tv.Id, userId, now, TvMemberSources.Link, link.CreatedBy);
            db.TvMembers.Add(member);
            TvMembershipLedger.Record(db, TvCommandNames.MemberAdd, [member], userId, origin.Client, now);
            await TvMembershipLedger.ReconcileAsync(db, tv.Id, [], [userId], now, cancellationToken);
            await TvMembershipLedger.TrackRemovalsAsync(db, tv.Id, [], [userId], now, cancellationToken);
        }

        await RecordAsync(TvCommandNames.ShareAccept, link.Id, tv.Id, origin, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return new TvShareAccepted(tv.Id, tv.Name);
    }

    /// <summary>
    /// The list of who uses a module always has the accounts from before the modules were granted one by one, so an active account also has
    /// to hold it now. A paused one holds nothing until it comes back, and is told apart by having no module at all.
    /// </summary>
    private async Task<bool> StillUsesTheTvAsync(Guid userId, CancellationToken cancellationToken)
    {
        if (!(await roles.ListWithModuleAsync(AccessPermissions.TvModule, cancellationToken)).Any(a => a.UserId == userId))
        {
            return false;
        }

        if (await HoldsAsync(AccessPermissions.TvModule))
        {
            return true;
        }

        foreach (var module in AccessPermissions.Modules)
        {
            if (await HoldsAsync(module))
            {
                return false;
            }
        }

        return true;

        async Task<bool> HoldsAsync(string module) =>
            (await accounts.WithPermissionAsync(module, cancellationToken)).Any(a => a.UserId == userId);
    }

    private IQueryable<TvShareLink> Live(Guid tvId, DateTimeOffset now) =>
        db.TvShareLinks.Where(l => l.TvId == tvId && l.UsedAt == null && l.RevokedAt == null && l.ExpiresAt > now);

    /// <summary>Saves the pending changes together with the trail. The detail is the id of the link, never the secret.</summary>
    private Task RecordAsync(
        string command, Guid linkId, Guid tvId, TvCommandOrigin origin, DateTimeOffset now, CancellationToken cancellationToken) =>
        audit.RecordAsync(
            CommandAuditEntry.Create(
                origin.UserId, null, command, $"link={linkId}", ok: true, errorCode: null, latencyMs: null, origin.Client, now, tvId),
            cancellationToken);

    /// <summary>Null when the text does not have the shape of one of our secrets.</summary>
    private static byte[]? HashOf(string? secret)
    {
        if (string.IsNullOrWhiteSpace(secret) || secret.Length > SecretBytes * 2)
        {
            return null;
        }

        try
        {
            var bytes = Base64Url.DecodeFromChars(secret);
            return bytes.Length == SecretBytes ? SHA256.HashData(bytes) : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }
}

internal static class TvShareLinksEndpoint
{
    public const string InvalidType = "tv-share-link-invalid";
    public const string TooManyType = "tv-too-many-share-links";

    public static void MapTvShareLinks(this IEndpointRouteBuilder group)
    {
        group.MapPost("/tvs/{id:guid}/share-links", CreateAsync).RequireTvOwner()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<TvShareLinkCreated>()
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapGet("/tvs/{id:guid}/share-links", ListAsync).RequireTvOwner().Produces<TvShareLinkList>();
        group.MapDelete("/tvs/{id:guid}/share-links/{linkId:guid}", RevokeAsync).RequireTvOwner()
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapPost("/share-links/accept", AcceptAsync).RequireAuthorization(TvAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<TvShareAccepted>()
            .ProducesProblem(StatusCodes.Status410Gone)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static async Task<IResult> CreateAsync(
        Guid id, ICurrentUser current, HttpContext http, TvShareLinksHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        if (await TvOwnerAccess.MissingConfirmationAsync(http) is { } missing) return missing;
        var (link, full) = await handler.CreateAsync(id, origin, ct);
        if (full)
        {
            return Results.Problem(
                statusCode: StatusCodes.Status409Conflict,
                title: "Há links demais esperando para esta TV. Cancele algum antes.",
                type: ProblemDetailsExtensions.TypeBase + TooManyType);
        }

        if (link is null) return Results.NotFound();
        // The secret only exists in this answer: no intermediary may keep it.
        http.Response.Headers.CacheControl = "no-store";
        return TypedResults.Ok(link);
    }

    private static async Task<IResult> ListAsync(Guid id, TvShareLinksHandler handler, CancellationToken ct) =>
        TypedResults.Ok(await handler.ListAsync(id, ct));

    private static async Task<IResult> RevokeAsync(
        Guid id, Guid linkId, ICurrentUser current, HttpContext http, TvShareLinksHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        return await handler.RevokeAsync(id, linkId, origin, ct) ? TypedResults.NoContent() : Results.NotFound();
    }

    private static async Task<IResult> AcceptAsync(
        AcceptTvShareLinkRequest? request, ICurrentUser current, HttpContext http, TvShareLinksHandler handler, CancellationToken ct)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin) return TvProblems.Unauthenticated();
        return await handler.AcceptAsync(request?.Secret, origin, ct) is { } accepted
            ? TypedResults.Ok(accepted)
            : Results.Problem(
                statusCode: StatusCodes.Status410Gone,
                title: "Este link não vale mais. Peça outro.",
                type: ProblemDetailsExtensions.TypeBase + InvalidType);
    }
}

/// <summary>
/// Deletes the links that ended (expired, used or revoked) longer ago than <see cref="TvModuleOptions.ShareLinkRetentionDays"/>.
/// Runs in the daily retention service that already exists.
/// </summary>
internal static class TvShareLinkCleanup
{
    public const string JobName = "tv_share_links";

    public static async Task<long> RunAsync(TvDbContext db, TimeProvider time, TimeSpan retention, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(time);

        var cutoff = time.GetUtcNow() - retention;
        return await db.TvShareLinks
            .Where(l => l.ExpiresAt < cutoff || l.UsedAt < cutoff || l.RevokedAt < cutoff)
            .ExecuteDeleteAsync(cancellationToken);
    }

    public static IServiceCollection AddTvShareLinks(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.AddScoped<TvShareLinksHandler>();
        services.AddSingleton(new AuditPurgeJob(
            JobName,
            async (provider, cancellationToken) => await RunAsync(
                provider.GetRequiredService<TvDbContext>(),
                provider.GetRequiredService<TimeProvider>(),
                provider.GetRequiredService<IOptions<TvModuleOptions>>().Value.ShareLinkRetention,
                cancellationToken)));
        return services;
    }
}
