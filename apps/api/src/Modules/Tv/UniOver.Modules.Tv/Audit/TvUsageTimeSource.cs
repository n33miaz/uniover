using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Tv.Audit;

/// <summary>
/// When a person used the TV, from the same lines of <c>command_audit</c> that <see cref="TvUsageSource"/> counts. The commands of the
/// cloud come joined by minute. The direct channel writes only its opening and, at the end, the sum of what it carried: it becomes one
/// stretch with that sum, and an open channel that has not reported yet is worth nothing. The scheduled power off is not use, and a
/// command that did not reach the TV is not either.
/// </summary>
internal sealed partial class TvUsageTimeSource(TvDbContext db, IAccessLifetime access, IOptions<TvModuleOptions> options)
    : IUsageTimeSource
{
    private const string DirectPrefix = "via=direct ";
    private const string DirectOpened = "via=direct opened";
    private const string DirectReplaced = " reason=replaced";
    private const string Scheduled = "scheduled";

    /// <summary>
    /// How long before the period the lines of the channels are read. Much longer than a channel lives: without the opening of a replaced
    /// channel, its closing would take the opening of the next one, which may close inside the period.
    /// </summary>
    private static readonly TimeSpan OpeningLookback = TimeSpan.FromDays(1);

    public string ModulePermission => AccessPermissions.TvModule;

    private sealed record Minute(Guid TvId, DateTimeOffset First, DateTimeOffset Last, int Actions);

    private sealed record DirectLine(Guid TvId, string? AgentId, string? Detail, DateTimeOffset At);

    public async Task<IReadOnlyList<UsageStretch>> ReadAsync(
        Guid userId, DateTimeOffset since, DateTimeOffset until, IReadOnlyCollection<Guid>? things, CancellationToken cancellationToken)
    {
        if (things is { Count: 0 })
        {
            return [];
        }

        var commands = TvUsageSource.Commands;
        var minutes = await db.Database.SqlQuery<Minute>(
            $"""
            SELECT tv_id, min(occurred_at) AS first, max(occurred_at) AS last, count(*)::int AS actions
            FROM tv.command_audit
            WHERE user_id = {userId} AND occurred_at >= {since} AND occurred_at < {until} AND ok AND command = ANY({commands})
              AND (detail IS NULL OR (detail NOT LIKE {DirectPrefix + "%"} AND NOT (command = {TvCommandNames.PowerOff} AND detail = {Scheduled})))
            GROUP BY tv_id, date_trunc('minute', occurred_at)
            """).ToListAsync(cancellationToken);

        var lookback = since - OpeningLookback;
        var direct = await db.CommandAudit.AsNoTracking()
            .Where(r => r.UserId == userId && r.OccurredAt >= lookback && r.OccurredAt < until
                && commands.Contains(r.Command) && r.Detail != null && r.Detail.StartsWith(DirectPrefix))
            .OrderBy(r => r.OccurredAt)
            .Select(r => new DirectLine(r.TvId, r.AgentId, r.Detail, r.OccurredAt))
            .ToListAsync(cancellationToken);

        var openings = await NextOpeningsAsync(direct, options.Value.DirectOverlap, cancellationToken);

        var stretches = minutes
            .Select(m => (m.TvId, From: m.First, To: m.Last, m.Actions))
            .Concat(Channels(direct, openings, access.Longest, options.Value.DirectOverlap).Where(c => c.To >= since))
            .ToList();
        // What was done on a record that was joined counts under the name of the TV that stayed.
        var joined = await db.JoinedAmongAsync(stretches.Select(s => s.TvId).Concat(things ?? []), cancellationToken);
        stretches = [.. stretches.Select(s => s with { TvId = joined.GetValueOrDefault(s.TvId, s.TvId) })];
        if (things is not null)
        {
            // Only here: before the channels are joined with their openings, it would change how long they lasted.
            var asked = things.Select(id => joined.GetValueOrDefault(id, id)).ToHashSet();
            stretches.RemoveAll(s => !asked.Contains(s.TvId));
        }

        var ids = stretches.Select(s => s.TvId).Distinct().ToArray();
        var names = await db.Tvs.AsNoTracking().Where(t => ids.Contains(t.Id))
            .ToDictionaryAsync(t => t.Id, t => t.Name, cancellationToken);

        return [.. stretches.Select(s => new UsageStretch(userId, s.From, s.To, s.Actions, names.GetValueOrDefault(s.TvId)))];
    }

    /// <summary>
    /// The openings around the closings that say they were replaced, of every TV and account of those computers: the next channel
    /// may be any of them. Only the computer and the instant are read.
    /// </summary>
    private async Task<ILookup<string?, DateTimeOffset>> NextOpeningsAsync(
        IReadOnlyList<DirectLine> lines, TimeSpan overlap, CancellationToken cancellationToken)
    {
        var replaced = lines.Where(l => l.Detail!.EndsWith(DirectReplaced, StringComparison.Ordinal)).ToList();
        if (replaced.Count == 0)
        {
            return Array.Empty<DirectLine>().ToLookup(l => l.AgentId, l => l.At);
        }

        var agents = replaced.Select(l => l.AgentId).Distinct().ToArray();
        var from = replaced[0].At - overlap;
        var to = replaced[^1].At + overlap;
        var openings = await db.CommandAudit.AsNoTracking()
            .Where(r => r.OccurredAt >= from && r.OccurredAt <= to && agents.Contains(r.AgentId) && r.Detail == DirectOpened)
            .Select(r => new { r.AgentId, r.OccurredAt })
            .ToListAsync(cancellationToken);
        return openings.ToLookup(o => o.AgentId, o => o.OccurredAt);
    }

    /// <summary>
    /// Joins each closing (one line for the keys and another for the texts, at the same instant) with the last opening before it, of
    /// the same TV and computer, and not older than a channel can live: a channel never outlives the access token that opened it. The
    /// computer keeps one channel at a time: a new one closes the one before, whose closing says so and may arrive within
    /// <paramref name="overlap"/> of the new opening, so that closing takes the opening before the last. Unless the computer has another
    /// opening after that last one, up to <paramref name="overlap"/> after the closing: then the other one is the new channel, not yet
    /// recorded or of another TV or account, and the last one is the channel that closed. A channel that carried nothing
    /// leaves no closing: its opening is dropped with the one taken after it. A closing without an opening is worth its own instant.
    /// </summary>
    private static IEnumerable<(Guid TvId, DateTimeOffset From, DateTimeOffset To, int Actions)> Channels(
        IEnumerable<DirectLine> lines, ILookup<string?, DateTimeOffset> openings, TimeSpan longest, TimeSpan overlap)
    {
        foreach (var tv in lines.GroupBy(l => (l.TvId, l.AgentId)))
        {
            var open = new List<DateTimeOffset>();
            foreach (var instant in tv.GroupBy(l => l.At).OrderBy(g => g.Key))
            {
                open.RemoveAll(o => instant.Key - o > longest);
                var actions = instant.Sum(l => CountOf(l.Detail));
                if (actions > 0)
                {
                    var own = open.Count - 1;
                    if (own > 0 && instant.Key - open[own] <= overlap
                        && instant.Any(l => l.Detail!.EndsWith(DirectReplaced, StringComparison.Ordinal))
                        && !openings[tv.Key.AgentId].Any(o => o > open[own] && o - instant.Key <= overlap))
                    {
                        own--;
                    }

                    yield return (tv.Key.TvId, own >= 0 ? open[own] : instant.Key, instant.Key, actions);
                    open.RemoveRange(0, own + 1);
                }

                open.AddRange(instant.Where(l => l.Detail == DirectOpened).Select(l => l.At));
            }
        }
    }

    private static int CountOf(string? detail) =>
        detail is not null && CountPattern().Match(detail) is { Success: true } match
            ? int.Parse(match.Groups[1].ValueSpan, NumberStyles.None, CultureInfo.InvariantCulture)
            : 0;

    [GeneratedRegex("\\Avia=direct count=([0-9]{1,9}) ", RegexOptions.CultureInvariant)]
    private static partial Regex CountPattern();
}
