using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>
/// The opaque id of the TV a person chose, on the saved TV (<see cref="ConfiguredTv.NearbyId"/>): written here, under the lock of the
/// row, and read for the requests that make a TV ask something. It never goes to a log, the audit trail or an answer.
/// </summary>
internal sealed partial class NearbyTvIds(TvDbContext db, NearbyTvChoices choices, IAgentPresenceReader presence)
{
    /// <summary><c>\z</c> and not <c>$</c>, which accepts a line break at the end.</summary>
    [GeneratedRegex(@"^[0-9a-f]{16}\z")]
    public static partial Regex OpaqueId();

    /// <summary>
    /// The PC switched. A TV registered on it meanwhile takes the id only when it is of who chose; the one that was there,
    /// <paramref name="kept"/>, has to be the same. Whoever asked may have left: what the agent confirmed is written anyway.
    /// </summary>
    public async Task SwitchedAsync(NearbyTvChoices.Attempt attempt, Guid? kept, string tvId)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        var row = await LockAsync(attempt.Slug, CancellationToken.None);
        var same = row is not null && (kept is null ? row.UpdatedBy == attempt.UserId : row.TvId == kept);
        if (same && choices.IsCurrent(attempt))
        {
            await WriteAsync(row!.TvId, tvId, CancellationToken.None);
        }

        choices.Switched(attempt, tvId);
        await transaction.CommitAsync(CancellationToken.None);
    }

    /// <summary>The account registered a TV on the PC: it is the one the account chose there, when it chose one.</summary>
    public async Task RegisteredAsync(Guid tvId, string slug, Guid userId)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        var row = await LockAsync(slug, CancellationToken.None);
        if (row?.TvId == tvId && choices.Of(slug, userId) is { } id && OpaqueId().IsMatch(id))
        {
            await WriteAsync(tvId, id, CancellationToken.None);
        }

        choices.Settle(slug);
        await transaction.CommitAsync(CancellationToken.None);
    }

    /// <summary>The id to send with a request for <paramref name="tv"/>, or null when the agent would not know it or none serves.</summary>
    public async Task<string?> ForRequestAsync(TvTarget tv, CancellationToken cancellationToken)
    {
        if (!tv.IsPersisted || presence.Get(tv.AgentSlug)?.Capabilities.Contains(TvCapabilities.TargetV1, StringComparer.Ordinal) != true)
        {
            return null;
        }

        var id = await db.Tvs.Where(t => t.Id == tv.Id && t.AgentSlug == tv.AgentSlug).Select(t => t.NearbyId)
            .SingleOrDefaultAsync(cancellationToken);
        return id is not null && OpaqueId().IsMatch(id) ? id : null;
    }

    // Never through the tracked entity: an earlier read of the same request would hide what another one wrote.
    private async Task<OnPc?> LockAsync(string slug, CancellationToken cancellationToken) =>
        await db.Tvs.FromSqlInterpolated($"""SELECT * FROM "tv"."tvs" WHERE agent_slug = {slug} FOR UPDATE""").AsNoTracking()
            .SingleOrDefaultAsync(cancellationToken) is { } tv ? new OnPc(tv.Id, tv.UpdatedBy) : null;

    private Task<int> WriteAsync(Guid tvId, string id, CancellationToken cancellationToken) =>
        db.Tvs.Where(t => t.Id == tvId).ExecuteUpdateAsync(set => set.SetProperty(t => t.NearbyId, id), cancellationToken);

    /// <summary>The TV of the PC as it was on the locked row.</summary>
    private sealed record OnPc(Guid TvId, Guid UpdatedBy);
}
