using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;

namespace UniOver.Modules.Identity.Features.Households;

internal enum HouseholdStatus
{
    Done,

    /// <summary>In no household, or the id is not of this one: never says which.</summary>
    NotFound,

    /// <summary>The account may not take part (a guest while guests are not allowed, or an account without access).</summary>
    NotAllowed,
    NotOwner,
    AlreadyInHousehold,
    Full,
    TooManyInvites,
    OwnerMustStay,

    /// <summary>Unknown, expired, used or revoked: never says which.</summary>
    InviteInvalid,
}

/// <summary>
/// Everything that changes a household. Lock order, the same everywhere: the account row first (only who enters or loses the
/// account), then the household row. Every change, its audit line and its events are one transaction; leaving a method early
/// undoes it all, so a refused person does not spend the invite.
/// </summary>
internal sealed class HouseholdService(
    IdentityDbContext db, LoginAuditWriter audit, IEventBus events, TimeProvider time, IOptions<IdentityModuleOptions> options)
{
    private HouseholdOptions Limits => options.Value.Households;

    public async Task<HouseholdResponse?> GetAsync(Guid userId, CancellationToken ct)
    {
        var household = await db.Households.AsNoTracking().SingleOrDefaultAsync(
            h => h.DeletedAt == null && db.HouseholdMembers.Any(m => m.HouseholdId == h.Id && m.UserId == userId && m.RemovedAt == null), ct);
        if (household is null)
        {
            return null;
        }

        var owner = household.OwnerUserId;
        var members = await (
            from m in db.HouseholdMembers
            join u in db.Users on m.UserId equals u.Id
            where m.HouseholdId == household.Id && m.RemovedAt == null
            orderby m.JoinedAt, m.UserId
            select new HouseholdMemberResponse(u.Id, u.DisplayName, u.Id == owner, m.JoinedAt)).ToListAsync(ct);
        return new HouseholdResponse(household.Id, household.Name, owner == userId ? "owner" : "member", members);
    }

    public async Task<HouseholdStatus> CreateAsync(Guid userId, string name, ClientInfo client, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (!MayTakePart(await AccountSessions.LockAccountAsync(db, userId, ct)))
        {
            return HouseholdStatus.NotAllowed;
        }

        if (await IsInHouseholdAsync(userId, ct))
        {
            return HouseholdStatus.AlreadyInHousehold;
        }

        var now = time.GetUtcNow();
        var household = Household.Create(name, userId, now);
        db.Households.Add(household);
        db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, userId, invitedBy: null, now));
        audit.Add(userId, AuditEvents.HouseholdCreated, client, household.Id.ToString("N"));
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return HouseholdStatus.Done;
    }

    public Task<HouseholdStatus> RenameAsync(Guid userId, string name, ClientInfo client, CancellationToken ct) =>
        AsOwnerAsync(
            userId,
            household =>
            {
                household.Rename(name);
                audit.Add(userId, AuditEvents.HouseholdRenamed, client, household.Id.ToString("N"));
                return Task.FromResult(HouseholdStatus.Done);
            },
            ct);

    public Task<HouseholdStatus> DeleteAsync(Guid userId, ClientInfo client, CancellationToken ct) =>
        AsOwnerAsync(
            userId,
            async household =>
            {
                await EndAsync(household, userId, client, ct);
                return HouseholdStatus.Done;
            },
            ct);

    public async Task<(HouseholdStatus Status, HouseholdInviteCreatedResponse? Invite)> InviteAsync(
        Guid userId, ClientInfo client, CancellationToken ct)
    {
        HouseholdInviteCreatedResponse? created = null;
        var status = await AsOwnerAsync(
            userId,
            async household =>
            {
                var now = time.GetUtcNow();
                if (await Pending(household.Id, now).CountAsync(ct) >= Limits.MaxPendingInvites)
                {
                    return HouseholdStatus.TooManyInvites;
                }

                var (secret, hash) = SecretTokens.Generate();
                var invite = HouseholdInvite.Create(household.Id, hash, userId, now, Limits.InviteLifetime);
                db.HouseholdInvites.Add(invite);
                audit.Add(userId, AuditEvents.HouseholdInviteCreated, client, Detail(invite.Id, household.Id));
                created = new HouseholdInviteCreatedResponse(invite.Id, secret, invite.ExpiresAt);
                return HouseholdStatus.Done;
            },
            ct);
        return (status, status == HouseholdStatus.Done ? created : null);
    }

    public async Task<(HouseholdStatus Status, IReadOnlyList<HouseholdInviteResponse> Invites)> ListInvitesAsync(
        Guid userId, CancellationToken ct)
    {
        var household = await db.Households.AsNoTracking().SingleOrDefaultAsync(
            h => h.DeletedAt == null && db.HouseholdMembers.Any(m => m.HouseholdId == h.Id && m.UserId == userId && m.RemovedAt == null), ct);
        if (household?.OwnerUserId != userId)
        {
            return (household is null ? HouseholdStatus.NotFound : HouseholdStatus.NotOwner, []);
        }

        return (HouseholdStatus.Done, await Pending(household.Id, time.GetUtcNow())
            .OrderBy(i => i.CreatedAt).ThenBy(i => i.Id)
            .Select(i => new HouseholdInviteResponse(i.Id, i.CreatedAt, i.ExpiresAt))
            .ToListAsync(ct));
    }

    public Task<HouseholdStatus> RevokeInviteAsync(Guid userId, Guid inviteId, ClientInfo client, CancellationToken ct) =>
        AsOwnerAsync(
            userId,
            async household =>
            {
                var now = time.GetUtcNow();
                var invites = db.HouseholdInvites.Where(i => i.Id == inviteId && i.HouseholdId == household.Id);
                if (await invites.Where(i => i.UsedAt == null && i.RevokedAt == null)
                    .ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, now), ct) == 1)
                {
                    audit.Add(userId, AuditEvents.HouseholdInviteRevoked, client, Detail(inviteId, household.Id));
                    return HouseholdStatus.Done;
                }

                // Revoking again is not an error; an invite already accepted is a member now.
                var used = await invites.Select(i => (bool?)(i.UsedAt != null)).SingleOrDefaultAsync(ct);
                return used switch
                {
                    null => HouseholdStatus.NotFound,
                    true => HouseholdStatus.InviteInvalid,
                    false => HouseholdStatus.Done,
                };
            },
            ct);

    /// <summary>What the invite is for, before accepting it. Changes nothing.</summary>
    public async Task<(HouseholdStatus Status, HouseholdInvitePreviewResponse? Invite)> PreviewAsync(
        Guid userId, string? token, CancellationToken ct)
    {
        if (!MayTakePart(await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == userId, ct)))
        {
            return (HouseholdStatus.NotAllowed, null);
        }

        if (SecretTokens.Hash(token) is not { } hash)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        var now = time.GetUtcNow();
        var preview = await (
            from i in db.HouseholdInvites
            join h in db.Households on i.HouseholdId equals h.Id
            where i.TokenHash == hash && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now && h.DeletedAt == null
            select new HouseholdInvitePreviewResponse(h.Name, i.ExpiresAt)).SingleOrDefaultAsync(ct);
        return (preview is null ? HouseholdStatus.InviteInvalid : HouseholdStatus.Done, preview);
    }

    public async Task<HouseholdStatus> AcceptAsync(Guid userId, string? token, ClientInfo client, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (!MayTakePart(await AccountSessions.LockAccountAsync(db, userId, ct)))
        {
            return HouseholdStatus.NotAllowed;
        }

        if (SecretTokens.Hash(token) is not { } hash
            || await db.HouseholdInvites.AsNoTracking().SingleOrDefaultAsync(i => i.TokenHash == hash, ct) is not { } invite
            || await LockAsync(invite.HouseholdId, ct) is not { } household)
        {
            return HouseholdStatus.InviteInvalid;
        }

        // Read under the household lock: a membership that ended after this invite was created needs a newer one.
        // The invite stays valid for anybody else.
        if (await db.HouseholdMembers.AnyAsync(
            m => m.HouseholdId == household.Id && m.UserId == userId && m.RemovedAt >= invite.CreatedAt, ct))
        {
            return HouseholdStatus.InviteInvalid;
        }

        // The conditional update decides, not the read above: of two people with the same link, one finds no row.
        var now = time.GetUtcNow();
        var claimed = await db.HouseholdInvites
            .Where(i => i.Id == invite.Id && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.UsedAt, now).SetProperty(i => i.UsedBy, userId), ct);
        if (claimed != 1)
        {
            return HouseholdStatus.InviteInvalid;
        }

        if (await IsInHouseholdAsync(userId, ct))
        {
            return HouseholdStatus.AlreadyInHousehold;
        }

        if (await db.HouseholdMembers.CountAsync(m => m.HouseholdId == household.Id && m.RemovedAt == null, ct) >= Limits.MaxMembers)
        {
            return HouseholdStatus.Full;
        }

        if (await db.HouseholdMembers.SingleOrDefaultAsync(m => m.HouseholdId == household.Id && m.UserId == userId, ct) is { } returning)
        {
            returning.Rejoin(invite.CreatedBy, now);
        }
        else
        {
            db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, userId, invite.CreatedBy, now));
        }

        audit.Add(userId, AuditEvents.HouseholdInviteAccepted, client, Detail(invite.Id, household.Id));
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return HouseholdStatus.Done;
    }

    public Task<HouseholdStatus> RemoveMemberAsync(Guid userId, Guid memberId, ClientInfo client, CancellationToken ct) =>
        AsOwnerAsync(
            userId,
            async household =>
            {
                if (memberId == userId)
                {
                    return HouseholdStatus.OwnerMustStay;
                }

                if (await ActiveMemberAsync(household.Id, memberId, ct) is not { } member)
                {
                    return HouseholdStatus.NotFound;
                }

                await CloseAsync(member);
                audit.Add(userId, AuditEvents.HouseholdMemberRemoved, client, Detail(memberId, household.Id));
                return HouseholdStatus.Done;
            },
            ct);

    public Task<HouseholdStatus> LeaveAsync(Guid userId, ClientInfo client, CancellationToken ct) =>
        AsMemberAsync(
            userId,
            async (household, member) =>
            {
                if (household.OwnerUserId == userId)
                {
                    return HouseholdStatus.OwnerMustStay;
                }

                await CloseAsync(member);
                audit.Add(userId, AuditEvents.HouseholdMemberLeft, client, household.Id.ToString("N"));
                return HouseholdStatus.Done;
            },
            ct);

    public Task<HouseholdStatus> TransferAsync(Guid userId, Guid newOwnerId, ClientInfo client, CancellationToken ct) =>
        AsOwnerAsync(
            userId,
            async household =>
            {
                if (await ActiveMemberAsync(household.Id, newOwnerId, ct) is null)
                {
                    return HouseholdStatus.NotFound;
                }

                if (newOwnerId == userId)
                {
                    return HouseholdStatus.Done;
                }

                if (!MayTakePart(await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Id == newOwnerId, ct)))
                {
                    return HouseholdStatus.NotAllowed;
                }

                household.TransferTo(newOwnerId);
                audit.Add(userId, AuditEvents.HouseholdOwnerTransferred, client, Detail(newOwnerId, household.Id));
                return HouseholdStatus.Done;
            },
            ct);

    /// <summary>
    /// The account lost its access for good. Runs inside the caller's transaction, which already holds the account row, and is
    /// saved by it. A household whose owner is gone ends: nobody receives the ownership without having been chosen.
    /// </summary>
    public async Task RemoveAccountAsync(Guid actorId, Guid accountId, ClientInfo client, CancellationToken ct)
    {
        if (await FindAsync(accountId, ct) is not var (household, member))
        {
            return;
        }

        if (household.OwnerUserId == accountId)
        {
            await EndAsync(household, actorId, client, ct);
            return;
        }

        await CloseAsync(member);
        audit.Add(actorId, AuditEvents.HouseholdMemberRemoved, client, Detail(accountId, household.Id));
    }

    private static string Detail(Guid subject, Guid householdId) => $"{subject:N}|{householdId:N}";

    private bool MayTakePart(User? user) =>
        user is { IsBlocked: false } && (user.Role == AccountRoles.Owner || Limits.AllowGuests);

    private Task<bool> IsInHouseholdAsync(Guid userId, CancellationToken ct) =>
        db.HouseholdMembers.AnyAsync(m => m.UserId == userId && m.RemovedAt == null, ct);

    private Task<HouseholdMember?> ActiveMemberAsync(Guid householdId, Guid userId, CancellationToken ct) =>
        db.HouseholdMembers.SingleOrDefaultAsync(m => m.HouseholdId == householdId && m.UserId == userId && m.RemovedAt == null, ct);

    private IQueryable<HouseholdInvite> Pending(Guid householdId, DateTimeOffset now) =>
        db.HouseholdInvites.Where(i => i.HouseholdId == householdId && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now);

    private Task<Household?> LockAsync(Guid householdId, CancellationToken ct) =>
        db.Households
            .FromSqlInterpolated($"SELECT * FROM identity.households WHERE id = {householdId} AND deleted_at IS NULL FOR UPDATE")
            .SingleOrDefaultAsync(ct);

    /// <summary>The household of the account, locked, and its member row read after the lock.</summary>
    private async Task<(Household Household, HouseholdMember Member)?> FindAsync(Guid userId, CancellationToken ct)
    {
        var id = await db.HouseholdMembers.Where(m => m.UserId == userId && m.RemovedAt == null)
            .Select(m => (Guid?)m.HouseholdId).SingleOrDefaultAsync(ct);
        return id is { } householdId
            && await LockAsync(householdId, ct) is { } household
            && await ActiveMemberAsync(householdId, userId, ct) is { } member
                ? (household, member)
                : null;
    }

    private async Task<HouseholdStatus> AsMemberAsync(
        Guid userId, Func<Household, HouseholdMember, Task<HouseholdStatus>> change, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await FindAsync(userId, ct) is not var (household, member))
        {
            return HouseholdStatus.NotFound;
        }

        var status = await change(household, member);
        if (status == HouseholdStatus.Done)
        {
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
        }

        return status;
    }

    private Task<HouseholdStatus> AsOwnerAsync(Guid userId, Func<Household, Task<HouseholdStatus>> change, CancellationToken ct) =>
        AsMemberAsync(
            userId,
            (household, _) => household.OwnerUserId == userId ? change(household) : Task.FromResult(HouseholdStatus.NotOwner),
            ct);

    private async Task CloseAsync(HouseholdMember member)
    {
        var now = time.GetUtcNow();
        member.Remove(now);
        await events.PublishAsync(new HouseholdMemberRemoved(IdGenerator.NewId(), now, member.HouseholdId, member.UserId));
    }

    private async Task EndAsync(Household household, Guid actorId, ClientInfo client, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var members = await db.HouseholdMembers.Where(m => m.HouseholdId == household.Id && m.RemovedAt == null).ToListAsync(ct);
        foreach (var member in members)
        {
            await CloseAsync(member);
        }

        await Pending(household.Id, now).ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, now), ct);
        household.Delete(now);
        await events.PublishAsync(new HouseholdDeleted(IdGenerator.NewId(), now, household.Id), ct);
        audit.Add(actorId, AuditEvents.HouseholdDeleted, client, household.Id.ToString("N"));
    }
}
