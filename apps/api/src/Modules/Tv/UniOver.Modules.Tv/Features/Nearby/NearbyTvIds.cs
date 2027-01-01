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
    /// Forgets the id before the PC is told to switch: if the answer is lost, or this process stops, no doubtful id is left. Who calls
    /// it ends the attempt.
    /// </summary>
    public async Task<Former?> ForgetAsync(string slug, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var former = await LockAsync(slug, cancellationToken);
        if (former?.NearbyId is not null)
        {
            await WriteAsync(former.TvId, null, cancellationToken);
        }

        await transaction.CommitAsync(cancellationToken);
        return former;
    }

    /// <summary>The PC switched. Whoever asked may have left: what the agent confirmed is written anyway.</summary>
    public Task SwitchedAsync(NearbyTvChoices.Attempt attempt, Former? former, string tvId) =>
        EndAsync(attempt, former, tvId, () => choices.Switched(attempt, tvId));

    /// <summary>The PC surely stayed on the TV it had, so the former id is right again.</summary>
    public Task StayedAsync(NearbyTvChoices.Attempt attempt, Former? former) =>
        EndAsync(attempt, former, former?.NearbyId, () => choices.Stayed(attempt));

    /// <summary>The account registered a TV on the PC: it is the one the account chose there, when it chose one.</summary>
    public async Task RegisteredAsync(Guid tvId, string slug, Guid userId)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        var row = await LockAsync(slug, CancellationToken.None);
        if (row?.TvId == tvId && choices.Of(slug, userId) is { } id && OpaqueId().IsMatch(id))
        {
            await WriteAsync(tvId, id, CancellationToken.None);
        }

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

    private async Task EndAsync(NearbyTvChoices.Attempt attempt, Former? former, string? id, Action end)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        var row = await LockAsync(attempt.Slug, CancellationToken.None);
        // A TV registered meanwhile takes it only when it is of who chose; one that was there has to be the same.
        var same = row is not null && (former is null ? row.UpdatedBy == attempt.UserId : row.TvId == former.TvId);
        if (same && id is not null && choices.IsCurrent(attempt))
        {
            await WriteAsync(row!.TvId, id, CancellationToken.None);
        }

        end();
        await transaction.CommitAsync(CancellationToken.None);
    }

    // Never through the tracked entity: an earlier read of the same request would hide what another one wrote.
    private async Task<Former?> LockAsync(string slug, CancellationToken cancellationToken) =>
        await db.Tvs.FromSqlInterpolated($"""SELECT * FROM "tv"."tvs" WHERE agent_slug = {slug} FOR UPDATE""").AsNoTracking()
            .SingleOrDefaultAsync(cancellationToken) is { } tv ? new Former(tv.Id, tv.NearbyId, tv.UpdatedBy) : null;

    private Task<int> WriteAsync(Guid tvId, string? id, CancellationToken cancellationToken) =>
        db.Tvs.Where(t => t.Id == tvId).ExecuteUpdateAsync(set => set.SetProperty(t => t.NearbyId, id), cancellationToken);

    /// <summary>The TV of the PC as it was on the locked row.</summary>
    internal sealed record Former(Guid TvId, string? NearbyId, Guid UpdatedBy);
}
