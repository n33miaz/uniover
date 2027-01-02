using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// The icons an account keeps apart from its TVs (<see cref="TvAppIcon"/>). Everything here is of one owner: an account never reads or
/// writes the icons of another. What one keeps is bounded, because the packages come from the agent: both ways of keeping run
/// inside the transaction of the caller and drop the oldest rows over the limits of <see cref="TvModuleOptions"/>.
/// </summary>
internal sealed class TvAppIcons(
    TvDbContext db, IAgentDirectory agents, IAccountRoleDirectory accounts, TimeProvider time, IOptions<TvModuleOptions> options)
    : IUserAccessListener
{
    /// <summary>
    /// The account that owns the TV, by the rule of <see cref="ITvOwnership"/>; null when none of today does. The Devices only answers what
    /// a given account paired, so the accounts that use the module are asked, in one query.
    /// </summary>
    public async Task<Guid?> OwnerOfAsync(string? agentSlug, Guid? ownerId, CancellationToken cancellationToken)
    {
        if (agentSlug is not { } slug)
        {
            return ownerId is { } owner && !await accounts.IsRemovedAsync(owner, cancellationToken) ? owner : null;
        }

        Guid[] users = [.. (await accounts.ListWithModuleAsync(AccessPermissions.TvModule, cancellationToken)).Select(a => a.UserId)];
        var paired = await agents.ListSlugsPairedByAsync(users, cancellationToken);
        return paired.Where(p => p.Value.Contains(slug, StringComparer.Ordinal)).Select(p => (Guid?)p.Key).FirstOrDefault();
    }

    /// <summary>The icons the account has for these apps.</summary>
    public async Task<Dictionary<string, ShortcutIcon>> ForAsync(Guid ownerId, IEnumerable<string> packages, CancellationToken cancellationToken)
    {
        string[] asked = [.. packages];
        return await db.AppIcons.AsNoTracking().Where(i => i.OwnerId == ownerId && asked.Contains(i.Package))
            .ToDictionaryAsync(i => i.Package, i => i.ToIcon(), StringComparer.Ordinal, cancellationToken);
    }

    /// <summary>
    /// Keeps the icons that the TV has just sent, over the ones of before. The rows are already saved, in the transaction of the caller. In
    /// one statement and in order, because two TVs of the account may send the same app at once.
    /// </summary>
    public Task KeepNewAsync(Guid ownerId, Guid tvId, string[] packages, CancellationToken cancellationToken) =>
        KeepAsync(
            ownerId,
            $"""
            INSERT INTO "tv"."app_icons" AS kept (owner_id, package, icon_mime, icon_data, icon_sha256, updated_at)
            SELECT {ownerId}, s.package, s.icon_mime, s.icon_data, s.icon_sha256, {time.GetUtcNow()} FROM "tv"."shortcuts" s
            WHERE s.tv_id = {tvId} AND s.package = ANY({packages}) AND s.icon_data IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM "tv"."app_icons" o
                WHERE o.owner_id = {ownerId} AND o.package = s.package AND o.icon_sha256 = s.icon_sha256 AND o.icon_mime = s.icon_mime)
            ORDER BY s.package
            ON CONFLICT (owner_id, package) DO UPDATE SET
                icon_mime = EXCLUDED.icon_mime, icon_data = EXCLUDED.icon_data, icon_sha256 = EXCLUDED.icon_sha256, updated_at = EXCLUDED.updated_at
            """,
            cancellationToken);

    /// <summary>Before the TV goes: only what the account lacks, because what it has came later from some TV.</summary>
    public Task KeepLackingAsync(Guid ownerId, Guid tvId, CancellationToken cancellationToken) =>
        KeepAsync(
            ownerId,
            $"""
            INSERT INTO "tv"."app_icons" (owner_id, package, icon_mime, icon_data, icon_sha256, updated_at)
            SELECT {ownerId}, package, icon_mime, icon_data, icon_sha256, {time.GetUtcNow()} FROM "tv"."shortcuts"
            WHERE tv_id = {tvId} AND icon_data IS NOT NULL
            ORDER BY package
            ON CONFLICT (owner_id, package) DO NOTHING
            """,
            cancellationToken);

    /// <summary>
    /// Runs the insert and then drops what passes the limits. One account at a time until the commit: otherwise two TVs would each
    /// count without the rows of the other.
    /// </summary>
    private async Task KeepAsync(Guid ownerId, FormattableString insert, CancellationToken cancellationToken)
    {
        if (db.Database.CurrentTransaction is null)
        {
            // Without one the lock ends with its own statement and guards nothing.
            throw new InvalidOperationException("The app icons are only kept inside a transaction of the caller.");
        }

        var lockKey = $"tv.app_icons:{ownerId}";
        await db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(hashtextextended({lockKey}, 0))", cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(insert, cancellationToken);
        await db.Database.ExecuteSqlInterpolatedAsync(
            $"""
            DELETE FROM "tv"."app_icons" WHERE owner_id = {ownerId} AND package IN (
                SELECT package FROM (
                    SELECT package, row_number() OVER newest AS position, sum(octet_length(icon_data)) OVER newest AS bytes
                    FROM "tv"."app_icons" WHERE owner_id = {ownerId}
                    WINDOW newest AS (ORDER BY updated_at DESC, package)) ranked
                WHERE position > {options.Value.AppIconsPerOwner} OR bytes > {options.Value.AppIconBytesPerOwner})
            """, cancellationToken);
    }

    /// <summary>The icons go with the account. A paused one comes back with what it had.</summary>
    public async Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);
        if (change.Kind == UserAccessChangeKind.AccountDisabled && await accounts.IsRemovedAsync(change.UserId, cancellationToken))
        {
            await db.AppIcons.Where(i => i.OwnerId == change.UserId).ExecuteDeleteAsync(cancellationToken);
        }
    }
}
