using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Modules.Tv.Features.Siri;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// The record of a phone stays after it was joined to the one of a PC, out of every list but the one of an old app of its owner. It is
/// erased when no old app had it for <see cref="TvModuleOptions.ForgettingAppDays"/> and the TV that stayed has answered a command.
/// </summary>
internal static class JoinedTvs
{
    public const string JobName = "tv_joined";

    /// <summary>What the TV itself carries out. The other commands that succeed may end at the PC or at the server.</summary>
    internal static readonly string[] Answers =
    [
        TvCommandNames.Key, TvCommandNames.Text, TvCommandNames.AppLaunch, TvCommandNames.PowerOff, TvCommandNames.SettingsOpen,
        TvCommandNames.InputSelect,
    ];

    public static Task<bool> IsJoinedAsync(this TvDbContext db, Guid id, CancellationToken cancellationToken) =>
        db.TvJoins.AnyAsync(j => j.FromId == id, cancellationToken);

    /// <summary>The TV that each of these records became; the ones that were not joined are left out.</summary>
    public static async Task<Dictionary<Guid, Guid>> JoinedAmongAsync(this TvDbContext db, IEnumerable<Guid> ids, CancellationToken cancellationToken)
    {
        Guid[] asked = [.. ids.Distinct()];
        return await db.TvJoins.AsNoTracking().Where(j => asked.Contains(j.FromId)).ToDictionaryAsync(j => j.FromId, j => j.IntoId, cancellationToken);
    }

    /// <summary>Every record of these TVs, the joined ones included: what was done on one of them was done on the TV that stayed.</summary>
    public static async Task<Guid[]> WithJoinedAsync(this TvDbContext db, IReadOnlyCollection<Guid> ids, CancellationToken cancellationToken)
    {
        var joined = await db.JoinedAmongAsync(ids, cancellationToken);
        Guid[] stayed = [.. ids.Select(id => joined.GetValueOrDefault(id, id)).Distinct()];
        var from = await db.TvJoins.AsNoTracking().Where(j => stayed.Contains(j.IntoId)).Select(j => j.FromId).ToListAsync(cancellationToken);
        return [.. stayed, .. from];
    }

    /// <summary>With the TV goes the record kept for the old app. Saved by the caller, in its transaction.</summary>
    public static async Task RemoveKeptAsync(TvDbContext db, Guid intoId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        foreach (var kept in await db.Tvs.Where(t => db.TvJoins.Any(j => j.IntoId == intoId && j.FromId == t.Id)).ToListAsync(cancellationToken))
        {
            await ManageTvsHandler.DeleteDataAsync(db, kept.Id, now, cancellationToken);
            db.Tvs.Remove(kept);
        }
    }

    public static async Task<long> EraseAsync(TvDbContext db, TimeProvider time, TimeSpan wait, CancellationToken cancellationToken)
    {
        var limit = time.GetUtcNow() - wait;
        var due = db.TvJoins.AsNoTracking().Where(j =>
            db.Tvs.Any(t => t.Id == j.FromId && (t.ForgettingAppAt == null || t.ForgettingAppAt < limit))
            && db.CommandAudit.Any(c => c.TvId == j.IntoId && c.Ok && c.OccurredAt > j.JoinedAt && Answers.Contains(c.Command)));
        var erased = 0L;
        foreach (var id in await due.Select(j => j.FromId).ToListAsync(cancellationToken))
        {
            await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
            await TvMembershipLedger.LockAsync(db, cancellationToken);
            await TvRowLock.LockAsync(db, id, cancellationToken);
            // Read again under the lock: an old app may have received it meanwhile.
            if (await due.SingleOrDefaultAsync(j => j.FromId == id, cancellationToken) is not { } join)
            {
                continue;
            }

            await db.TvAccountDefaults.Where(d => d.TvId == id)
                .ExecuteUpdateAsync(set => set.SetProperty(d => d.TvId, join.IntoId), cancellationToken);
            await MoveSiriKeysAsync(db, id, join.IntoId, cancellationToken);
            await PhoneAccessRows.MoveAsync(db, id, join.IntoId, cancellationToken);
            await ManageTvsHandler.DeleteDataAsync(db, id, time.GetUtcNow(), cancellationToken);
            erased += await db.Tvs.Where(t => t.Id == id).ExecuteDeleteAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        return erased;
    }

    /// <summary>The ids of the apps go with the record, so its keys take the ones of the same packages in the TV that stayed.</summary>
    private static async Task MoveSiriKeysAsync(TvDbContext db, Guid fromId, Guid intoId, CancellationToken cancellationToken)
    {
        var apps = await db.Shortcuts.AsNoTracking().Where(s => s.TvId == fromId)
            .Join(db.Shortcuts.Where(s => s.TvId == intoId), o => o.Package, s => s.Package, (o, s) => new { From = o.Id, Into = s.Id })
            .ToDictionaryAsync(a => SiriActions.AppCode(a.From), a => SiriActions.AppCode(a.Into), cancellationToken);
        foreach (var key in await db.SiriTokens.Where(t => t.TvId == fromId).ToListAsync(cancellationToken))
        {
            key.MoveTo(intoId, SiriActions.Replace(key.Actions, apps));
        }

        await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>In the retention service that exists, once a day.</summary>
    public static IServiceCollection AddJoinedTvRetention(this IServiceCollection services) =>
        services.AddSingleton(new AuditPurgeJob(
            JobName,
            async (provider, cancellationToken) => await EraseAsync(
                provider.GetRequiredService<TvDbContext>(),
                provider.GetRequiredService<TimeProvider>(),
                provider.GetRequiredService<IOptions<TvModuleOptions>>().Value.ForgettingAppWait,
                cancellationToken)));
}
