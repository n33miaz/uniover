using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Npgsql;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Vacuum.Domain;
using UniOver.Modules.Vacuum.Persistence;

namespace UniOver.Modules.Vacuum.Features;

/// <param name="AgentId">The PC, by the id that the seal of the key uses.</param>
/// <param name="Since">When the PC confirmed the key; while it waits, when the delivery began.</param>
/// <param name="State"><c>waiting</c>, <c>ready</c>, <c>key_changed</c> or <c>removing</c>.</param>
internal sealed record VacuumCarrierResponse(string AgentId, string Name, DateTimeOffset Since, string State);

/// <summary>What was asked for, or the code of the refusal; neither when there is no such robot or PC for this account.</summary>
internal sealed record VacuumResult<T>(T? Value, string? Refusal = null)
    where T : class
{
    public static readonly VacuumResult<T> NotFound = new(null, null);
}

/// <summary>
/// The key of a robot in the PCs of its holder, and the commands through them. A PC of another account, shared or not, is one that does not
/// exist. The sealed text only passes: it is in no table, log or answer.
/// </summary>
internal sealed partial class VacuumCarriers(
    VacuumDbContext db, VacuumRobots robots, IAgentDirectory agents, VacuumPcs pcs, VacuumPcTurns turns, VacuumKeeper keeper,
    TimeProvider time, ILogger<VacuumCarriers> logger)
{
    /// <summary>The PCs with the key of each robot, oldest first. Only the ones that the holder still has.</summary>
    public async Task<ILookup<Guid, VacuumCarrierResponse>> ListAsync(Guid ownerId, CancellationToken cancellationToken)
    {
        var carriers = await db.Carriers.AsNoTracking()
            .Where(c => db.Robots.Any(r => r.Id == c.RobotId && r.OwnerId == ownerId))
            .OrderBy(c => c.Since).ThenBy(c => c.AgentSlug)
            .ToListAsync(cancellationToken);
        var names = carriers.Count == 0
            ? []
            : (await agents.ListActivePairedByAsync(ownerId, cancellationToken)).ToDictionary(a => a.Slug, a => a.Name, StringComparer.Ordinal);
        return carriers.Where(c => names.ContainsKey(c.AgentSlug))
            .ToLookup(c => c.RobotId, c => new VacuumCarrierResponse(c.AgentSlug, names[c.AgentSlug], c.Since, c.State));
    }

    /// <summary>Opens a delivery in the PC, which makes a pair of keys for it and shows its code.</summary>
    public async Task<VacuumResult<VacuumDeliveryResponse>> BeginAsync(Guid ownerId, Guid robotId, string slug, CancellationToken cancellationToken)
    {
        if (await robots.OwnedAsync(ownerId, robotId, cancellationToken) is not { } robot || !await HasPcAsync(ownerId, slug, cancellationToken))
        {
            return VacuumResult<VacuumDeliveryResponse>.NotFound;
        }

        // Asked before the PC shows a code for nothing, and again when the delivery is written.
        if (await WhyNotAsync(robotId, slug, cancellationToken) is { } reason)
        {
            return new(null, reason);
        }

        var transferId = Guid.CreateVersion7();
        var answer = await pcs.AskAsync(
            slug, AgentMessageTypes.VacuumKeyBeginV1, new { transferId, robotId, name = robot.Name }, AgentMessageTypes.VacuumKeyOfferV1, cancellationToken);
        if (answer.Refusal is { } refusal)
        {
            return new(null, refusal);
        }

        var offer = answer.Body!.Value;
        if (offer.GetProperty("transferId").GetGuid() != transferId)
        {
            return new(null, VacuumCodes.Failed);
        }

        try
        {
            return await StoreAsync(robotId, slug, transferId, answer.SessionId!.Value) is { } refused
                ? new(null, refused)
                : new(new VacuumDeliveryResponse(transferId, offer.GetProperty("publicKey").GetString()!));
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ForeignKeyViolation)
        {
            // The robot was removed while the PC answered.
            return VacuumResult<VacuumDeliveryResponse>.NotFound;
        }
    }

    /// <summary>Why this PC takes no delivery of this robot now; null when it does.</summary>
    private async Task<string?> WhyNotAsync(Guid robotId, string slug, CancellationToken cancellationToken)
    {
        if (await Row(robotId, slug).AnyAsync(c => c.State == VacuumCarrierStates.Removing, cancellationToken))
        {
            // The list that erases the key may have been lost: it goes again.
            keeper.Queue(slug);
            return VacuumCodes.Busy;
        }

        var others = db.Carriers.Where(c => c.AgentSlug == slug && c.RobotId != robotId && c.State != VacuumCarrierStates.Removing);
        return await others.CountAsync(cancellationToken) >= VacuumCarrier.MaxPerPc ? VacuumCodes.Invalid : null;
    }

    /// <summary>Writes the delivery that the PC opened. It replaces the one that was open for this robot in this PC.</summary>
    /// <returns>Why not, when something changed while the PC answered.</returns>
    private async Task<string?> StoreAsync(Guid robotId, string slug, Guid transferId, Guid session)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(CancellationToken.None);
        // One delivery of the PC at a time: two that arrive together cannot pass the limit.
        var key = $"vacuum.carriers:{slug}";
        await db.Database.ExecuteSqlAsync($"select pg_advisory_xact_lock(hashtextextended({key}, 0))", CancellationToken.None);
        if (await WhyNotAsync(robotId, slug, CancellationToken.None) is { } reason)
        {
            return reason;
        }

        // A key that already works goes on working until another one replaces it, and one that is leaving goes on leaving.
        var now = time.GetUtcNow();
        var until = now + VacuumCarrier.DeliveryTime;
        var written = await db.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO vacuum.carriers (robot_id, agent_slug, since, state, transfer_id, transfer_session, transfer_until)
            VALUES ({robotId}, {slug}, {now}, {VacuumCarrierStates.Waiting}, {transferId}, {session}, {until})
            ON CONFLICT (robot_id, agent_slug) DO UPDATE SET
                since = CASE WHEN carriers.state = {VacuumCarrierStates.Waiting} THEN excluded.since ELSE carriers.since END,
                transfer_id = excluded.transfer_id, transfer_session = excluded.transfer_session, transfer_until = excluded.transfer_until
            WHERE carriers.state <> {VacuumCarrierStates.Removing}
            """,
            CancellationToken.None);
        await transaction.CommitAsync(CancellationToken.None);
        return written == 1 ? null : VacuumCodes.Busy;
    }

    /// <summary>Hands the sealed key to the PC. A null refusal with a value means that it opened the key, read the robot and kept it.</summary>
    public async Task<VacuumResult<string>> GiveAsync(
        Guid ownerId, Guid robotId, string slug, Guid transferId, string sealedKey, CancellationToken cancellationToken)
    {
        var carrier = Row(robotId, slug).Where(c => c.State != VacuumCarrierStates.Removing);
        if (await robots.OwnedAsync(ownerId, robotId, cancellationToken) is null
            || !await HasPcAsync(ownerId, slug, cancellationToken)
            || !await carrier.AnyAsync(cancellationToken))
        {
            return VacuumResult<string>.NotFound;
        }

        // The turn comes first: the delivery is used only when the key can leave.
        using var turn = await turns.EnterAsync(slug, cancellationToken);
        if (pcs.WhyNot(slug) is { } reason)
        {
            return new(null, reason);
        }

        if (pcs.SessionOf(slug) is not { } session || !await UseAsync(carrier, transferId, session, cancellationToken))
        {
            return new(null, VacuumCodes.Expired);
        }

        // From here on the caller may leave: what the PC keeps has to be written.
        var answer = await pcs.AskAsync(
            slug, AgentMessageTypes.VacuumKeyPutV1, new { transferId, robotId, @sealed = sealedKey }, reply: null, CancellationToken.None, session);
        if (answer.Refusal is { } refusal)
        {
            if (refusal == AgentErrors.StalledCode)
            {
                await PutBackAsync(carrier, transferId, session);
            }
            else if (answer.PerhapsSent)
            {
                // The PC may have kept it: the list takes out a key that was never confirmed.
                keeper.Queue(slug);
            }

            return new(null, refusal);
        }

        var now = time.GetUtcNow();
        if (await carrier.ExecuteUpdateAsync(
            set => set.SetProperty(c => c.State, VacuumCarrierStates.Ready).SetProperty(c => c.Since, now), CancellationToken.None) == 0)
        {
            // Taken away while the PC kept it: the list that it already heard may have come before the key.
            keeper.Queue(slug);
            return VacuumResult<string>.NotFound;
        }

        return new(slug);
    }

    /// <summary>Uses the delivery up, before anything leaves: of two requests, also on two instances, only one goes on.</summary>
    /// <returns>False when it is not open for this robot in this PC on this connection.</returns>
    private async Task<bool> UseAsync(IQueryable<VacuumCarrier> carrier, Guid transferId, Guid session, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        return await carrier
            .Where(c => c.TransferId == transferId && c.TransferSession == session && c.TransferUntil > now)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.TransferId, (Guid?)null), cancellationToken) == 1;
    }

    /// <summary>
    /// Opens again a delivery whose key did not leave. Not when another one began meanwhile, nor when the robot is leaving the PC or the
    /// time of the delivery ended.
    /// </summary>
    private Task<int> PutBackAsync(IQueryable<VacuumCarrier> carrier, Guid transferId, Guid session)
    {
        var now = time.GetUtcNow();
        return carrier
            .Where(c => c.TransferId == null && c.TransferSession == session && c.TransferUntil > now)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.TransferId, transferId), CancellationToken.None);
    }

    /// <returns>False when the account has no such robot, or the PC has no key of it.</returns>
    public async Task<bool> TakeAsync(Guid ownerId, Guid robotId, string slug, CancellationToken cancellationToken)
    {
        if (await robots.OwnedAsync(ownerId, robotId, cancellationToken) is null
            || await Row(robotId, slug).ExecuteUpdateAsync(set => set.SetProperty(c => c.State, VacuumCarrierStates.Removing), cancellationToken) == 0)
        {
            return false;
        }

        keeper.Queue(slug);
        return true;
    }

    public async Task<VacuumResult<VacuumStateResponse>> ReadAsync(Guid userId, Guid robotId, CancellationToken cancellationToken)
    {
        if (await robots.UsableAsync(userId, robotId, cancellationToken) is not { } robot)
        {
            return VacuumResult<VacuumStateResponse>.NotFound;
        }

        var answer = await AskRobotAsync(robot, AgentMessageTypes.VacuumReadV1, new { robotId }, cancellationToken);
        return answer.Refusal is { } refusal ? new(null, refusal) : new(new VacuumStateResponse(ControlsOf(answer)));
    }

    /// <summary>Sends the command to one PC, once. Whatever is not known to have stayed out of the robot is <c>uncertain</c>.</summary>
    /// <param name="value">A word, true or false; null in an action.</param>
    public async Task<VacuumResult<VacuumCommandResponse>> CommandAsync(
        Guid userId, Guid robotId, string control, JsonElement? value, CancellationToken cancellationToken)
    {
        if (await robots.UsableAsync(userId, robotId, cancellationToken) is not { } robot)
        {
            return VacuumResult<VacuumCommandResponse>.NotFound;
        }

        var body = new Dictionary<string, object> { ["robotId"] = robotId, ["control"] = control };
        if (value is { } given)
        {
            body["value"] = given;
        }

        // Without the token of the request: a caller that leaves would free its idempotency key, and the same press would go twice.
        var answer = await AskRobotAsync(robot, AgentMessageTypes.VacuumCommandV1, body, CancellationToken.None);
        var outcome = answer switch
        {
            { Refusal: null } => VacuumOutcomes.Done,
            { PerhapsSent: true } => VacuumOutcomes.Uncertain,
            _ => answer.Refusal,
        };
        await RecordAsync(userId, robotId, control, outcome);
        return outcome switch
        {
            VacuumOutcomes.Done => new(new VacuumCommandResponse(outcome, ControlsOf(answer))),
            VacuumOutcomes.Uncertain => new(new VacuumCommandResponse(outcome)),
            _ => new(null, outcome),
        };
    }

    /// <summary>Asks the oldest ready PC of the holder that is connected, and no other.</summary>
    private async Task<VacuumPcAnswer> AskRobotAsync<TBody>(VacuumRobot robot, string type, TBody body, CancellationToken cancellationToken)
    {
        var ready = await db.Carriers.AsNoTracking()
            .Where(c => c.RobotId == robot.Id && c.State == VacuumCarrierStates.Ready)
            .OrderBy(c => c.Since).ThenBy(c => c.AgentSlug)
            .ToListAsync(cancellationToken);
        ready.RemoveAll(c => !pcs.IsConnected(c.AgentSlug));
        if (ready.Count == 0)
        {
            return new VacuumPcAnswer(AgentErrors.OfflineCode);
        }

        // One that left the account may still have its row and its connection for an instant.
        var own = (await agents.ListActivePairedByAsync(robot.OwnerId, cancellationToken)).Select(a => a.Slug).ToHashSet(StringComparer.Ordinal);
        if (ready.Find(c => own.Contains(c.AgentSlug)) is not { } chosen)
        {
            return new VacuumPcAnswer(AgentErrors.OfflineCode);
        }

        var answer = await pcs.AskAsync(chosen.AgentSlug, type, body, AgentMessageTypes.VacuumStateV1, cancellationToken);
        if (answer.Refusal == VacuumCodes.NotPaired)
        {
            // Only the key that was used: one confirmed meanwhile has another instant.
            await Row(robot.Id, chosen.AgentSlug)
                .Where(c => c.State == VacuumCarrierStates.Ready && c.Since == chosen.Since)
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.State, VacuumCarrierStates.KeyChanged), CancellationToken.None);
        }

        // The state of another robot is not an answer to this request.
        return answer.Body is { } state && state.GetProperty("robotId").GetGuid() != robot.Id
            ? new VacuumPcAnswer(VacuumCodes.Failed, PerhapsSent: true)
            : answer;
    }

    /// <summary>The command already ended: a trail that fails is told in the log and does not change the answer.</summary>
    private async Task RecordAsync(Guid userId, Guid robotId, string control, string outcome)
    {
        try
        {
            await robots.RecordCommandAsync(userId, robotId, control, outcome);
        }
        catch (Exception ex) when (ex is DbUpdateException or NpgsqlException)
        {
            LogNotRecorded(robotId, outcome, ex.GetType().Name);
        }
    }

    private IQueryable<VacuumCarrier> Row(Guid robotId, string slug) => db.Carriers.Where(c => c.RobotId == robotId && c.AgentSlug == slug);

    private async Task<bool> HasPcAsync(Guid ownerId, string slug, CancellationToken cancellationToken) =>
        (await agents.ListActivePairedByAsync(ownerId, cancellationToken)).Any(a => a.Slug == slug);

    private static List<VacuumControlResponse> ControlsOf(VacuumPcAnswer answer) =>
        answer.Body!.Value.GetProperty("controls").Deserialize<List<VacuumControlResponse>>(JsonSerializerOptions.Web)!;

    [LoggerMessage(Level = LogLevel.Error, Message = "The command to the robot vacuum {RobotId} ended ({Outcome}) and did not enter the trail ({ErrorType}).")]
    private partial void LogNotRecorded(Guid robotId, string outcome, string errorType);
}
