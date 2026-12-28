using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Vacuum.Audit;
using UniOver.Modules.Vacuum.Domain;
using UniOver.Modules.Vacuum.Persistence;
using UniOver.SharedKernel;

namespace UniOver.Modules.Vacuum.Features;

/// <summary>The robots of an account. The account always comes from the session, and a robot is only looked for among its own.</summary>
internal sealed class VacuumRobots(VacuumDbContext db, VacuumKeeper keeper, TimeProvider time)
{
    public Task<List<VacuumRobot>> ListAsync(Guid ownerId, CancellationToken cancellationToken) =>
        db.Robots.AsNoTracking().Where(r => r.OwnerId == ownerId).OrderBy(r => r.CreatedAt).ThenBy(r => r.Id).ToListAsync(cancellationToken);

    /// <summary>
    /// The robot that this account may read and command, or null: the only place that decides it. Today it is the holder.
    /// </summary>
    public Task<VacuumRobot?> UsableAsync(Guid userId, Guid id, CancellationToken cancellationToken) => OwnedAsync(userId, id, cancellationToken);

    /// <summary>The robot that this account holds, or null.</summary>
    public Task<VacuumRobot?> OwnedAsync(Guid ownerId, Guid id, CancellationToken cancellationToken) =>
        db.Robots.AsNoTracking().SingleOrDefaultAsync(r => r.Id == id && r.OwnerId == ownerId, cancellationToken);

    /// <summary>The robot with this hash: the one the account already has, as it is, or a new one.</summary>
    /// <returns>Null when the robot is new and the account has <see cref="VacuumRobot.MaxPerAccount"/> already.</returns>
    public async Task<VacuumRobot?> AddAsync(Guid ownerId, string name, string hash, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // One add of the account at a time: requests that arrive together cannot pass the limit.
        var key = $"vacuum.robots:{ownerId}";
        await db.Database.ExecuteSqlInterpolatedAsync($"select pg_advisory_xact_lock(hashtextextended({key}, 0))", cancellationToken);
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
        var pcs = await PcsOfAsync(r => r.Id == id && r.OwnerId == ownerId, cancellationToken);
        var removed = await ChangeAsync(ownerId, id, robot =>
        {
            db.Robots.Remove(robot);
            Record(VacuumAuditActions.RobotRemove, robot);
        }, cancellationToken);
        pcs.ForEach(keeper.Queue);
        return removed;
    }

    public async Task ForgetAccountAsync(Guid ownerId, CancellationToken cancellationToken)
    {
        var pcs = await PcsOfAsync(r => r.OwnerId == ownerId, cancellationToken);
        await db.Robots.Where(r => r.OwnerId == ownerId).ExecuteDeleteAsync(cancellationToken);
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

    private Task<List<string>> PcsOfAsync(Expression<Func<VacuumRobot, bool>> robots, CancellationToken cancellationToken) =>
        db.Robots.Where(robots)
            .Join(db.Carriers, r => r.Id, c => c.RobotId, (_, c) => c.AgentSlug)
            .Distinct()
            .ToListAsync(cancellationToken);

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
