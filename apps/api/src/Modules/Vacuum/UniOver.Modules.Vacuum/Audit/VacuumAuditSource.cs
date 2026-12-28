using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Vacuum.Domain;
using UniOver.Modules.Vacuum.Features;
using UniOver.Modules.Vacuum.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Vacuum.Audit;

/// <summary>The codes of the trail, stored as the page of activities reads them.</summary>
internal static class VacuumAuditActions
{
    public const string RobotAdd = "vacuum.robot.add";
    public const string RobotRename = "vacuum.robot.rename";
    public const string RobotRemove = "vacuum.robot.remove";

    public const string RobotCommand = "vacuum.robot.command";

    public static IReadOnlyList<string> All { get; } = [RobotAdd, RobotRename, RobotRemove, RobotCommand];
}

/// <summary>The trail of the robots for the administrator, kept as long as the other trails of security (<c>vacuum.purge_audit</c>).</summary>
internal sealed class VacuumAuditSource(VacuumDbContext db) : IAuditSource
{
    public AuditSourceInfo Info { get; } = new(VacuumModule.Name, AuditRetentionPolicy.SecurityDays, VacuumAuditActions.All);

    public async Task<IReadOnlyList<AuditRecord>> ReadAsync(AuditQuery query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        IQueryable<VacuumRobotAuditEntry> rows = db.RobotAudit.AsNoTracking();
        switch (query.Outcome)
        {
            case AuditOutcome.Success:
                rows = rows.Where(r => r.Outcome == null || r.Outcome == VacuumOutcomes.Done);
                break;
            case AuditOutcome.Failure:
                rows = rows.Where(r => r.Outcome != null && r.Outcome != VacuumOutcomes.Done);
                break;
            case AuditOutcome.Denied:
                // What a person may not do is not written.
                return [];
        }

        if (query.From is { } from)
        {
            rows = rows.Where(r => r.OccurredAt >= from);
        }

        if (query.To is { } to)
        {
            rows = rows.Where(r => r.OccurredAt < to);
        }

        if (query.Actions is { Count: > 0 } actions)
        {
            rows = rows.Where(r => actions.Contains(r.Event));
        }

        if (query.PersonId is { } person)
        {
            rows = rows.Where(r => r.ActorUserId == person);
        }

        if (query.After is { } cursor)
        {
            var at = cursor.OccurredAt;
            var id = cursor.Id;
            rows = cursor.TieFor(VacuumModule.Name) switch
            {
                AuditTie.SameSource => rows.Where(r => r.OccurredAt < at || (r.OccurredAt == at && r.Id.CompareTo(id) < 0)),
                AuditTie.IncludeSameInstant => rows.Where(r => r.OccurredAt <= at),
                _ => rows.Where(r => r.OccurredAt < at),
            };
        }

        var found = await rows
            .OrderByDescending(r => r.OccurredAt)
            .ThenByDescending(r => r.Id)
            .Take(query.Limit)
            .ToListAsync(cancellationToken);

        return [.. found.Select(r => new AuditRecord(
            r.Id, r.OccurredAt, VacuumModule.Name, r.Event, r.ActorUserId, r.RobotId.ToString(), null,
            r.Outcome is null or VacuumOutcomes.Done ? AuditOutcome.Success : AuditOutcome.Failure,
            r.Outcome is null ? null : $"{r.Control}={r.Outcome}", null, null))];
    }
}
