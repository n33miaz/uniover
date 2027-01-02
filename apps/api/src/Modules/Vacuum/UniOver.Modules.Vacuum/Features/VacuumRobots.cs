using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Audit;
using UniOver.Modules.Vacuum.Domain;
using UniOver.Modules.Vacuum.Persistence;
using UniOver.SharedKernel;

namespace UniOver.Modules.Vacuum.Features;

/// <summary>A robot that an account reaches, its own or a received one.</summary>
/// <param name="Until">The first instant without it; null = no end, as an own one.</param>
internal sealed record VacuumReach(VacuumRobot Robot, bool Owned, DateTimeOffset? Until = null);

/// <summary>
/// The robots of an account and the ones it receives. The account always comes from the session; a change only looks among its own.
/// </summary>
internal sealed class VacuumRobots(VacuumDbContext db, VacuumFamily family, VacuumKeeper keeper, TimeProvider time)
{
    /// <summary>The robots that this account may read and command, its own first.</summary>
    public async Task<IReadOnlyList<VacuumReach>> ReachableAsync(Guid userId, CancellationToken cancellationToken)
    {
        var holds = await family.HoldsAsync(userId, cancellationToken);
        var received = await family.ReceivedAsync(userId, cancellationToken);
        var holders = received.Select(r => r.HolderId).Distinct().ToList();
        var robots = await db.Robots.AsNoTracking()
            .Where(r => (holds && r.OwnerId == userId) || holders.Contains(r.OwnerId))
            .OrderBy(r => r.OwnerId != userId).ThenBy(r => r.CreatedAt).ThenBy(r => r.Id)
            .ToListAsync(cancellationToken);

        var reached = new List<VacuumReach>(robots.Count);
        foreach (var robot in robots)
        {
            if (robot.OwnerId == userId)
            {
                reached.Add(new VacuumReach(robot, Owned: true));
            }
            else if (Ends(received, robot) is { Count: > 0 } ends)
            {
                reached.Add(new VacuumReach(robot, Owned: false, ends.Contains(null) ? null : ends.Max()));
            }
        }

        return reached;
    }

    /// <summary>
    /// The robot that this account may read and command, or null: the only place that decides it. The holder of a received one is the
    /// account that the robot belongs to now.
    /// </summary>
    public async Task<VacuumRobot?> UsableAsync(Guid userId, Guid id, CancellationToken cancellationToken)
    {
        if (await db.Robots.AsNoTracking().SingleOrDefaultAsync(r => r.Id == id, cancellationToken) is not { } robot)
        {
            return null;
        }

        var usable = robot.OwnerId == userId
            ? await family.HoldsAsync(userId, cancellationToken)
            : Ends(await family.ReceivedAsync(userId, cancellationToken), robot).Count > 0;
        return usable ? robot : null;
    }

    /// <summary>When each share that brings this robot ends; empty when none does.</summary>
    private static List<DateTimeOffset?> Ends(IReadOnlyList<ReceivedAccess> received, VacuumRobot robot) =>
        [.. received.Where(r => r.HolderId == robot.OwnerId && (r.ItemId is null || r.ItemId == robot.Id)).Select(r => r.Until)];

    /// <summary>The robot that this account holds, or null.</summary>
    public Task<VacuumRobot?> OwnedAsync(Guid ownerId, Guid id, CancellationToken cancellationToken) =>
        db.Robots.AsNoTracking().SingleOrDefaultAsync(r => r.Id == id && r.OwnerId == ownerId, cancellationToken);

    /// <summary>The robot with this hash: the one the account already has, as it is, or a new one.</summary>
    /// <returns>Null when the robot is new and the account has <see cref="VacuumRobot.MaxPerAccount"/> already.</returns>
    public async Task<VacuumRobot?> AddAsync(Guid ownerId, string name, string hash, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // Requests that arrive together cannot pass the limit.
        await LockAccountAsync(ownerId, cancellationToken);
        var own = db.Robots.AsNoTracking().Where(r => r.OwnerId == ownerId);
        if (await own.SingleOrDefaultAsync(r => r.Hash == hash, cancellationToken) is { } known)
        {
            return known;
        }

        if (await own.CountAsync(cancellationToken) >= VacuumRobot.MaxPerAccount)
        {
            return null;
        }

        var robot = new VacuumRobot { Id = IdGenerator.NewId(), OwnerId = ownerId, Name = name, Hash = hash, CreatedAt = time.GetUtcNow() };
        db.Robots.Add(robot);
        Record(VacuumAuditActions.RobotAdd, robot);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return robot;
    }

    /// <returns>False when the account has no such robot.</returns>
    public Task<bool> RenameAsync(Guid ownerId, Guid id, string name, CancellationToken cancellationToken) =>
        ChangeAsync(ownerId, id, robot =>
        {
            if (robot.Name != name)
            {
                robot.Name = name;
                Record(VacuumAuditActions.RobotRename, robot);
            }
        }, cancellationToken);

    /// <summary>The PCs leave with the robot. The list that each one receives no longer has it, at once or at its next <c>hello</c>.</summary>
    /// <returns>False when the account has no such robot.</returns>
    public async Task<bool> RemoveAsync(Guid ownerId, Guid id, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var held = await db.Database.SqlQuery<Guid>(
            $"""SELECT id AS "Value" FROM vacuum.robots WHERE id = {id} AND owner_id = {ownerId} FOR UPDATE""").ToListAsync(cancellationToken);
        var pcs = await TakeCarriersAsync(held, cancellationToken);
        var removed = await ChangeAsync(ownerId, id, robot =>
        {
            db.Robots.Remove(robot);
            Record(VacuumAuditActions.RobotRemove, robot);
        }, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        pcs.ForEach(keeper.Queue);
        return removed;
    }

    public async Task ForgetAccountAsync(Guid ownerId, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await LockAccountAsync(ownerId, cancellationToken);
        var held = await db.Database.SqlQuery<Guid>(
            $"""SELECT id AS "Value" FROM vacuum.robots WHERE owner_id = {ownerId} ORDER BY id FOR UPDATE""").ToListAsync(cancellationToken);
        var pcs = await TakeCarriersAsync(held, cancellationToken);
        await db.Robots.Where(r => r.OwnerId == ownerId).ExecuteDeleteAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        pcs.ForEach(keeper.Queue);
    }

    public Task RecordCommandAsync(Guid userId, Guid robotId, string control, string outcome)
    {
        db.RobotAudit.Add(new VacuumRobotAuditEntry
        {
            Id = IdGenerator.NewId(),
            Event = VacuumAuditActions.RobotCommand,
            ActorUserId = userId,
            RobotId = robotId,
            Control = control,
            Outcome = outcome,
            OccurredAt = time.GetUtcNow(),
        });
        return db.SaveChangesAsync(CancellationToken.None);
    }

    /// <summary>
    /// Deletes the rows of these robots and tells whose they were. The caller holds the robots: a delivery that arrives meanwhile was
    /// already written, and is here, or waits and finds no robot.
    /// </summary>
    private async Task<List<string>> TakeCarriersAsync(List<Guid> robotIds, CancellationToken cancellationToken)
    {
        // Locked in the order that every delete of several rows of this table follows, so that two never wait for each other.
        await db.Database.SqlQuery<Guid>(
            $"""SELECT robot_id AS "Value" FROM vacuum.carriers WHERE robot_id = ANY ({robotIds}) ORDER BY robot_id, agent_slug FOR UPDATE""")
            .ToListAsync(cancellationToken);
        var slugs = await db.Database.SqlQuery<string>(
            $"""DELETE FROM vacuum.carriers WHERE robot_id = ANY ({robotIds}) RETURNING agent_slug AS "Value" """).ToListAsync(cancellationToken);
        return [.. slugs.Distinct(StringComparer.Ordinal)];
    }

    /// <summary>One change of the list of robots of the account at a time, until the end of the transaction.</summary>
    private Task<int> LockAccountAsync(Guid ownerId, CancellationToken cancellationToken)
    {
        var key = $"vacuum.robots:{ownerId}";
        return db.Database.ExecuteSqlAsync($"select pg_advisory_xact_lock(hashtextextended({key}, 0))", cancellationToken);
    }

    private async Task<bool> ChangeAsync(Guid ownerId, Guid id, Action<VacuumRobot> change, CancellationToken cancellationToken)
    {
        if (await db.Robots.SingleOrDefaultAsync(r => r.Id == id && r.OwnerId == ownerId, cancellationToken) is not { } robot)
        {
            return false;
        }

        change(robot);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
            return true;
        }
        catch (DbUpdateConcurrencyException)
        {
            // Removed by another request after it was read: nothing of this one was written.
            return false;
        }
    }

    /// <summary>Written with the change itself, or not at all.</summary>
    private void Record(string action, VacuumRobot robot) => db.RobotAudit.Add(new VacuumRobotAuditEntry
    {
        Id = IdGenerator.NewId(),
        Event = action,
        ActorUserId = robot.OwnerId,
        RobotId = robot.Id,
        OccurredAt = time.GetUtcNow(),
    });
}

/// <summary>Erases the robots of an account that was removed. A paused one keeps them, whatever permissions it still has.</summary>
internal sealed class VacuumAccountListener(VacuumRobots robots, IAccountRoleDirectory directory) : IUserAccessListener
{
    public async Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);
        if (change.Kind == UserAccessChangeKind.AccountDisabled && await directory.IsRemovedAsync(change.UserId, cancellationToken))
        {
            await robots.ForgetAccountAsync(change.UserId, cancellationToken);
        }
    }
}
