using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Messaging;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel;
using static UniOver.Modules.Identity.Features.Households.HouseholdServiceQueries;

namespace UniOver.Modules.Identity.Features.Households;

internal enum HouseholdStatus
{
    Done,

    /// <summary>Holds no household, or the id is not of theirs: never says which.</summary>
    NotFound,

    /// <summary>The account may not take part (a guest while guests are not allowed, or an account without access).</summary>
    NotAllowed,
    AlreadyInHousehold,
    TooManyHouseholds,
    Full,
    TooManyShares,
    TooManyInvites,
    OwnerMustStay,
    InvalidKind,
    InvalidLength,

    /// <summary>Something chosen is not of who gives it: of another account, received, unknown or repeated, never says which.</summary>
    InvalidShares,

    /// <summary>The change gives more than before and was not confirmed.</summary>
    ConfirmationRequired,

    /// <summary>The access already goes as far as one touch can take it.</summary>
    ExtendLimit,

    /// <summary>The links of this holder create no more accounts.</summary>
    TooManyNewAccounts,
    EmailUnavailable,

    /// <summary>Unknown, expired, used or revoked: never says which.</summary>
    InviteInvalid,
}

/// <summary>
/// Everything that changes a household. Lock order, the same everywhere: the account row first (only who enters or loses the
/// account), then the household row. Every change, its audit line and its events are one transaction; leaving a method early
/// undoes it all, so a refused person does not spend the invite.
/// </summary>
internal sealed class HouseholdService(
    IdentityDbContext db, LoginAuditWriter audit, IEventBus events, TimeProvider time, IOptions<IdentityModuleOptions> options,
    AccessGrantsService grants, UserAccessNotifier access, HouseholdThings things)
{
    // Who receives something else after the change in progress; told by TellAsync, only after the commit.
    private readonly HashSet<Guid> _changed = [];

    private HouseholdOptions Limits => options.Value.Households;

    /// <summary>The families the account is in, each as it may see it.</summary>
    public async Task<HouseholdsResponse> GetAsync(Guid userId, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var households = await db.Households.AsNoTracking()
            .Where(h => h.DeletedAt == null && db.HouseholdMembers.Any(m => m.HouseholdId == h.Id && m.UserId == userId && m.RemovedAt == null))
            .OrderBy(h => h.CreatedAt).ThenBy(h => h.Id).ToListAsync(ct);
        var ids = households.Select(h => h.Id).ToList();
        var people = (await (
            from m in db.HouseholdMembers.AsNoTracking()
            join u in db.Users on m.UserId equals u.Id
            where ids.Contains(m.HouseholdId) && m.RemovedAt == null
            orderby m.JoinedAt, m.UserId
            select new { Member = m, u.DisplayName }).ToListAsync(ct)).ToLookup(p => p.Member.HouseholdId);
        var ownId = households.SingleOrDefault(h => h.OwnerUserId == userId)?.Id;
        var shares = await db.HouseholdShares.AsNoTracking().Where(s => s.HouseholdId == ownId).OrderBy(s => s.Id).ToListAsync(ct);

        // Who was removed between the two readings has nothing to see any more.
        var seen = households.Where(h => people[h.Id].Any(p => p.Member.UserId == userId)).Select(h =>
        {
            var isOwner = h.Id == ownId;
            var self = people[h.Id].Single(p => p.Member.UserId == userId).Member;
            var seesEverybody = self.Kind == HouseholdKinds.Family && self.PausedAt is null && !self.HasEnded(now);
            var members = people[h.Id]
                .Where(p => seesEverybody || p.Member.UserId == userId || p.Member.UserId == h.OwnerUserId)
                .Select(p => (p.Member, p.DisplayName, Details: isOwner || p.Member.UserId == userId))
                .Select(p => new HouseholdMemberResponse(
                    p.Member.UserId, p.DisplayName, p.Member.UserId == h.OwnerUserId, p.Member.JoinedAt,
                    p.Details ? p.Member.Kind : null, p.Details ? p.Member.Until : null, p.Details ? p.Member.Length : null,
                    p.Details ? p.Member.PausedAt is not null : null, isOwner ? Choices(shares, p.Member.UserId) : null));
            return new HouseholdResponse(
                h.Id, h.Name, isOwner ? "owner" : "member", [.. members], isOwner ? Choices(shares, userId: null) : null);
        }).ToList();
        return new HouseholdsResponse(seen.SingleOrDefault(h => h.Id == ownId), [.. seen.Where(h => h.Id != ownId)]);
    }

    public async Task<HouseholdStatus> CreateAsync(Guid userId, string name, ClientInfo client, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (!MayTakePart(await AccountSessions.LockAccountAsync(db, userId, ct)))
        {
            return HouseholdStatus.NotAllowed;
        }

        if (await db.Households.AnyAsync(h => h.OwnerUserId == userId && h.DeletedAt == null, ct))
        {
            return HouseholdStatus.AlreadyInHousehold;
        }

        if (await IsInTooManyAsync(userId, ct))
        {
            return HouseholdStatus.TooManyHouseholds;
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

    /// <param name="confirmed">Whether the session confirmed the action; asked only when the change gives more than before.</param>
    public async Task<HouseholdStatus> SetSharesAsync(
        Guid userId, IReadOnlyList<HouseholdShareChoice>? choices, Func<Task<bool>> confirmed, ClientInfo client, CancellationToken ct)
    {
        if (!await things.MayGiveAsync(userId, choices, forPerson: false, ct))
        {
            return HouseholdStatus.InvalidShares;
        }

        return await AsOwnerAsync(
            userId,
            async household =>
            {
                var before = await SharesAsync(household.Id, userId: null, ct);
                if (FamilyRules.GivesMore(HouseholdKinds.Family, before, HouseholdKinds.Family, Stored(choices!, forPerson: false))
                    && !await confirmed())
                {
                    return HouseholdStatus.ConfirmationRequired;
                }

                if (!await ReplaceSharesAsync(household.Id, userId: null, choices!, userId, ct))
                {
                    return HouseholdStatus.TooManyShares;
                }

                _changed.UnionWith(await MembersAsync(household.Id, ct));
                audit.Add(userId, AuditEvents.HouseholdSharesChanged, client,
                    $"{household.Id:N}|{string.Join(',', choices!.Select(c => c.Module).Distinct())}");
                return HouseholdStatus.Done;
            },
            ct);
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
        Guid userId, HouseholdInviteRequest request, ClientInfo client, CancellationToken ct)
    {
        var zone = await ZoneAsync(userId, ct);
        var choices = request.Shares ?? [];
        if (!HouseholdKinds.IsKnown(request.Kind))
        {
            return (HouseholdStatus.InvalidKind, null);
        }

        if (!FamilyLengths.TryParse(request.Length, time.GetUtcNow(), zone, out var length))
        {
            return (HouseholdStatus.InvalidLength, null);
        }

        if (!await things.MayGiveAsync(userId, choices, forPerson: true, ct))
        {
            return (HouseholdStatus.InvalidShares, null);
        }

        HouseholdInviteCreatedResponse? created = null;
        var status = await AsOwnerAsync(
            userId,
            async household =>
            {
                var now = time.GetUtcNow();
                if (await Pending(db, household.Id, now).CountAsync(ct) >= Limits.MaxPendingInvites)
                {
                    return HouseholdStatus.TooManyInvites;
                }

                if (await db.HouseholdShares.CountAsync(s => s.HouseholdId == household.Id, ct) + choices.Count > Limits.MaxShares)
                {
                    return HouseholdStatus.TooManyShares;
                }

                var (secret, hash) = SecretTokens.Generate();
                var invite = HouseholdInvite.Create(
                    household.Id, hash, userId, now, Limits.InviteLifetime, request.Kind!, length,
                    FamilyLengths.HasFixedEnd(length) ? FamilyLengths.End(length, now, zone) : null,
                    choices.Count == 0 ? null : JsonSerializer.Serialize(choices, JsonSerializerOptions.Web));
                db.HouseholdInvites.Add(invite);
                audit.Add(userId, AuditEvents.HouseholdInviteCreated, client, Detail(invite.Id, household.Id));
                created = new HouseholdInviteCreatedResponse(invite.Id, secret, invite.ExpiresAt);
                return HouseholdStatus.Done;
            },
            ct);
        return (status, status == HouseholdStatus.Done ? created : null);
    }

    public async Task<(HouseholdStatus Status, IReadOnlyList<HouseholdInviteResponse> Invites)> ListInvitesAsync(
        Guid userId, CancellationToken ct) =>
        await db.Households.Where(h => h.OwnerUserId == userId && h.DeletedAt == null).Select(h => (Guid?)h.Id).SingleOrDefaultAsync(ct) is { } id
            ? (HouseholdStatus.Done, await Pending(db, id, time.GetUtcNow())
                .OrderBy(i => i.CreatedAt).ThenBy(i => i.Id)
                .Select(i => new HouseholdInviteResponse(i.Id, i.CreatedAt, i.ExpiresAt, i.Kind, i.Length))
                .ToListAsync(ct))
            : (HouseholdStatus.NotFound, []);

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
        var found = await (
            from i in db.HouseholdInvites.AsNoTracking()
            join h in db.Households on i.HouseholdId equals h.Id
            where i.TokenHash == hash && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now && h.DeletedAt == null
            select new { Invite = i, Household = h }).SingleOrDefaultAsync(ct);
        if (found is null)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        var (invite, household) = (found.Invite, found.Household);
        var ofFamily = invite.Kind == HouseholdKinds.Family ? await SharesAsync(household.Id, userId: null, ct) : [];
        var own = ChoicesOf(invite);
        var modules = ofFamily.Where(s => own.All(c => c.Module != s.Module)).Select(s => s.Module)
            .Concat(own.Where(c => c.Scopes.Count > 0).Select(c => c.Module)).Distinct(StringComparer.Ordinal);
        return (HouseholdStatus.Done, new HouseholdInvitePreviewResponse(
            household.Name, invite.ExpiresAt, invite.Kind, EndOf(invite, now, await ZoneAsync(household.OwnerUserId, ct)), [.. modules]));
    }

    /// <returns>The household joined, when it is done.</returns>
    public async Task<(HouseholdStatus Status, Guid HouseholdId)> AcceptAsync(
        Guid userId, string? token, ClientInfo client, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (!MayTakePart(await AccountSessions.LockAccountAsync(db, userId, ct)))
        {
            return (HouseholdStatus.NotAllowed, default);
        }

        var (status, household) = await JoinAsync(userId, SecretTokens.Hash(token), client, ct);
        if (status != HouseholdStatus.Done)
        {
            return (status, default);
        }

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        _changed.Add(userId);
        await TellAsync();
        return (status, household!.Id);
    }

    /// <summary>
    /// Spends the invite and puts the account in the household, with what the invite says. Runs inside the caller's transaction, which
    /// already holds the account row, or creates it, and is saved by it.
    /// </summary>
    /// <param name="createdAt">The instant of an account that the invite creates, which is also the one of its use; null = it existed.</param>
    public async Task<(HouseholdStatus Status, Household? Household)> JoinAsync(
        Guid userId, byte[]? tokenHash, ClientInfo client, CancellationToken ct, DateTimeOffset? createdAt = null)
    {
        if (tokenHash is null
            || await db.HouseholdInvites.AsNoTracking().SingleOrDefaultAsync(i => i.TokenHash == tokenHash, ct) is not { } invite
            || await LockAsync(db, invite.HouseholdId, ct) is not { } household)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        // Read under the household lock: a membership that ended after this invite was created needs a newer one.
        // The invite stays valid for anybody else.
        var now = createdAt ?? time.GetUtcNow();
        var member = await db.HouseholdMembers.SingleOrDefaultAsync(m => m.HouseholdId == household.Id && m.UserId == userId, ct);
        var endedAt = member?.RemovedAt ?? (member?.HasEnded(now) == true ? member.Until : null);
        if (endedAt >= invite.CreatedAt)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        // The conditional update decides, not the read above: of two people with the same link, one finds no row.
        var claimed = await db.HouseholdInvites
            .Where(i => i.Id == invite.Id && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.UsedAt, now).SetProperty(i => i.UsedBy, userId), ct);
        if (claimed != 1)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        if (member is not null && endedAt is null)
        {
            return (HouseholdStatus.AlreadyInHousehold, null);
        }

        if (await IsFullAsync(household.Id, now, ct))
        {
            return (HouseholdStatus.Full, null);
        }

        // Who ended is still counted in this household, and does not take another place.
        if (member is not { RemovedAt: null } && await IsInTooManyAsync(userId, ct))
        {
            return (HouseholdStatus.TooManyHouseholds, null);
        }

        if (member is null)
        {
            db.HouseholdMembers.Add(member = HouseholdMember.Create(household.Id, userId, invite.CreatedBy, now));
        }
        else
        {
            member.Rejoin(invite.CreatedBy, now);
        }

        member.Set(invite.Kind, invite.Length, EndOf(invite, now, await ZoneAsync(household.OwnerUserId, ct)));
        if (!await ReplaceSharesAsync(household.Id, userId, ChoicesOf(invite), invite.CreatedBy, ct))
        {
            return (HouseholdStatus.TooManyShares, null);
        }

        audit.Add(userId, AuditEvents.HouseholdInviteAccepted, client, $"{Detail(invite.Id, household.Id)}|{UntilText(member.Until)}");
        return (HouseholdStatus.Done, household);
    }

    /// <summary>Changes who the person is, for how long or what they have. More than before needs the confirmation; less does not.</summary>
    /// <param name="confirmed">As in <see cref="SetSharesAsync"/>.</param>
    public async Task<HouseholdStatus> ChangeMemberAsync(
        Guid userId, Guid memberId, HouseholdMemberRequest request, Func<Task<bool>> confirmed, ClientInfo client, CancellationToken ct)
    {
        if (request is { Kind: null, Length: null, Shares: null })
        {
            return HouseholdStatus.InvalidLength;
        }

        if (request.Kind is not null && !HouseholdKinds.IsKnown(request.Kind))
        {
            return HouseholdStatus.InvalidKind;
        }

        var zone = await ZoneAsync(userId, ct);
        string? length = null;
        if (request.Length is not null && !FamilyLengths.TryParse(request.Length, time.GetUtcNow(), zone, out length))
        {
            return HouseholdStatus.InvalidLength;
        }

        if (request.Shares is not null && !await things.MayGiveAsync(userId, request.Shares, forPerson: true, ct))
        {
            return HouseholdStatus.InvalidShares;
        }

        return await AsHolderOfAsync(
            userId,
            memberId,
            async (household, member) =>
            {
                var now = time.GetUtcNow();
                var kind = request.Kind ?? member.Kind;
                var ofFamily = await SharesAsync(household.Id, userId: null, ct);
                var before = await SharesAsync(household.Id, memberId, ct);
                var after = request.Shares is { } chosen ? Stored(chosen, forPerson: true) : before;
                var (newLength, until) = request.Length is null
                    ? (member.Length, member.Until)
                    : (length, FamilyLengths.End(length, now, zone));
                var returns = member.HasEnded(now) && request.Length is not null;

                // A person of the family also receives what comes later, so entering it is more even while it has nothing.
                var more = returns
                    || (kind == HouseholdKinds.Family && member.Kind != kind)
                    || FamilyLengths.Reach(newLength, until, now, zone) > FamilyLengths.Reach(member.Length, member.Until, now, zone)
                    || FamilyRules.GivesMore(member.Kind, ofFamily.Concat(before), kind, ofFamily.Concat(after));
                if (more && !await confirmed())
                {
                    return HouseholdStatus.ConfirmationRequired;
                }

                if (returns && await IsFullAsync(household.Id, now, ct))
                {
                    return HouseholdStatus.Full;
                }

                member.Set(kind, newLength, until);
                if (request.Shares is { } shares && !await ReplaceSharesAsync(household.Id, memberId, shares, userId, ct))
                {
                    return HouseholdStatus.TooManyShares;
                }

                string?[] news =
                [
                    request.Kind is null ? null : $"kind={kind}",
                    request.Length is null ? null : UntilText(until),
                    request.Shares is null ? null : $"shares={request.Shares.Count}",
                ];
                audit.Add(userId, AuditEvents.HouseholdMemberChanged, client,
                    $"{Detail(memberId, household.Id)}|{string.Join(',', news.OfType<string>())}");
                return HouseholdStatus.Done;
            },
            ct);
    }

    /// <summary>Repeats the choice of the person once more. With no end there is nothing to extend.</summary>
    /// <param name="confirmed">Asked only after the end, when it brings the person back.</param>
    public async Task<HouseholdStatus> ExtendAsync(
        Guid userId, Guid memberId, Func<Task<bool>> confirmed, ClientInfo client, CancellationToken ct)
    {
        var zone = await ZoneAsync(userId, ct);
        return await AsHolderOfAsync(
            userId,
            memberId,
            async (household, member) =>
            {
                var now = time.GetUtcNow();
                if (member.Until is not { } until)
                {
                    return HouseholdStatus.ExtendLimit;
                }

                if (member.HasEnded(now))
                {
                    if (!await confirmed())
                    {
                        return HouseholdStatus.ConfirmationRequired;
                    }

                    if (await IsFullAsync(household.Id, now, ct))
                    {
                        return HouseholdStatus.Full;
                    }
                }

                if (FamilyLengths.Extend(member.Length, until, now, zone) is not { } next || next <= until)
                {
                    return HouseholdStatus.ExtendLimit;
                }

                member.Set(member.Kind, member.Length, next);
                audit.Add(userId, AuditEvents.HouseholdMemberExtended, client, $"{Detail(memberId, household.Id)}|{UntilText(next)}");
                return HouseholdStatus.Done;
            },
            ct);
    }

    /// <summary>Stops or gives back what the person receives. Doing it again changes nothing.</summary>
    public Task<HouseholdStatus> PauseAsync(Guid userId, Guid memberId, bool paused, ClientInfo client, CancellationToken ct) =>
        AsHolderOfAsync(
            userId,
            memberId,
            (household, member) =>
            {
                if (paused != (member.PausedAt is not null))
                {
                    if (paused)
                    {
                        member.Pause(time.GetUtcNow());
                    }
                    else
                    {
                        member.Resume();
                    }

                    audit.Add(
                        userId, paused ? AuditEvents.HouseholdMemberPaused : AuditEvents.HouseholdMemberResumed, client,
                        Detail(memberId, household.Id));
                }

                return Task.FromResult(HouseholdStatus.Done);
            },
            ct);

    public Task<HouseholdStatus> RemoveMemberAsync(Guid userId, Guid memberId, ClientInfo client, CancellationToken ct) =>
        AsHolderOfAsync(
            userId,
            memberId,
            async (household, member) =>
            {
                await CloseAsync(member, ct);
                audit.Add(userId, AuditEvents.HouseholdMemberRemoved, client, Detail(memberId, household.Id));
                return HouseholdStatus.Done;
            },
            ct);

    public Task<HouseholdStatus> LeaveAsync(Guid userId, Guid householdId, ClientInfo client, CancellationToken ct) =>
        InHouseholdAsync(
            () => LockAsync(db, householdId, ct),
            async household =>
            {
                if (await ActiveMemberAsync(db, household.Id, userId, ct) is not { } member)
                {
                    return HouseholdStatus.NotFound;
                }

                if (household.OwnerUserId == userId)
                {
                    return HouseholdStatus.OwnerMustStay;
                }

                await CloseAsync(member, ct);
                audit.Add(userId, AuditEvents.HouseholdMemberLeft, client, household.Id.ToString("N"));
                return HouseholdStatus.Done;
            },
            ct);

    /// <summary>
    /// The account lost its access for good. Runs inside the caller's transaction, which already holds the account row, and is
    /// saved by it, who calls <see cref="TellAsync"/> after the commit. The household it holds ends; it leaves the others.
    /// </summary>
    public async Task RemoveAccountAsync(Guid actorId, Guid accountId, ClientInfo client, CancellationToken ct)
    {
        // One order for all, so that two accounts removed together never wait for each other.
        var ids = await db.HouseholdMembers.Where(m => m.UserId == accountId && m.RemovedAt == null)
            .OrderBy(m => m.HouseholdId).Select(m => m.HouseholdId).ToListAsync(ct);
        foreach (var id in ids)
        {
            if (await LockAsync(db, id, ct) is not { } household || await ActiveMemberAsync(db, id, accountId, ct) is not { } member)
            {
                continue;
            }

            if (household.OwnerUserId == accountId)
            {
                await EndAsync(household, actorId, client, ct);
                continue;
            }

            await CloseAsync(member, ct);
            audit.Add(actorId, AuditEvents.HouseholdMemberRemoved, client, Detail(accountId, id));
        }
    }

    /// <summary>
    /// Deletes who ended <see cref="HouseholdOptions.ReturnDays"/> ago, in the daily cleaning. It takes no access away: that ended by
    /// itself. No line in the trail: the last one of the person says until when. Returns how many people were deleted.
    /// </summary>
    public async Task<long> RemoveEndedAsync(CancellationToken ct)
    {
        var limit = ReturnLimit();
        var removed = 0L;
        foreach (var id in await db.HouseholdMembers.Where(m => m.RemovedAt == null && m.Until <= limit)
            .Select(m => m.HouseholdId).Distinct().ToListAsync(ct))
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            if (await LockAsync(db, id, ct) is null)
            {
                continue;
            }

            // Read again under the lock: somebody may have been brought back.
            var ended = await db.HouseholdMembers.Where(m => m.HouseholdId == id && m.RemovedAt == null && m.Until <= limit).ToListAsync(ct);
            foreach (var member in ended)
            {
                await CloseAsync(member, ct);
                db.HouseholdMembers.Remove(member);
            }

            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            removed += ended.Count;
        }

        return removed;
    }

    /// <summary>
    /// The people in the household of the account receive other things, because what it holds changed: here it is valid at once, and what
    /// they have open is checked again. Call it after the commit.
    /// </summary>
    public async Task TellFamilyOfAsync(Guid holderId, CancellationToken ct)
    {
        _changed.UnionWith(await db.HouseholdMembers
            .Where(m => m.RemovedAt == null && m.UserId != holderId
                && db.Households.Any(h => h.Id == m.HouseholdId && h.OwnerUserId == holderId && h.DeletedAt == null))
            .Select(m => m.UserId).ToListAsync(ct));
        await TellAsync();
    }

    /// <summary>Forgets what is in memory of who the change reached, and then asks who keeps something open to check again.</summary>
    public async Task TellAsync()
    {
        Guid[] people = [.. _changed];
        _changed.Clear();
        foreach (var person in people)
        {
            grants.Invalidate(person);
        }

        foreach (var person in people)
        {
            await access.NotifyAsync(new UserAccessChange(person, UserAccessChangeKind.ThingsChanged));
        }
    }

    private Task<List<Guid>> MembersAsync(Guid householdId, CancellationToken ct) =>
        db.HouseholdMembers.Where(m => m.HouseholdId == householdId && m.RemovedAt == null).Select(m => m.UserId).ToListAsync(ct);

    private static string Detail(Guid subject, Guid householdId) => $"{subject:N}|{householdId:N}";

    private bool MayTakePart(User? user) =>
        user is { IsBlocked: false } && (user.Role == AccountRoles.Owner || Limits.AllowGuests);

    private DateTimeOffset ReturnLimit() => time.GetUtcNow().AddDays(-Limits.ReturnDays);

    private static string UntilText(DateTimeOffset? until) => until is { } end
        ? $"until={end.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)}"
        : $"until={FamilyLengths.Forever}";

    /// <summary>The time zone of the holder, in which a weekend and a chosen day end.</summary>
    private async Task<TimeZoneInfo> ZoneAsync(Guid holderId, CancellationToken ct) =>
        options.Value.Usage.ZoneOf(await db.Users.Where(u => u.Id == holderId).Select(u => u.TimeZone).SingleOrDefaultAsync(ct));

    private static DateTimeOffset? EndOf(HouseholdInvite invite, DateTimeOffset now, TimeZoneInfo zone) =>
        invite.Until ?? FamilyLengths.End(invite.Length, now, zone);

    private static List<HouseholdShareChoice> ChoicesOf(HouseholdInvite invite) =>
        invite.SharesJson is { } json ? JsonSerializer.Deserialize<List<HouseholdShareChoice>>(json, JsonSerializerOptions.Web)! : [];

    private static IReadOnlyList<HouseholdShareChoice> Choices(IEnumerable<HouseholdShare> shares, Guid? userId) =>
        [.. shares.Where(s => s.UserId == userId).Select(s => new HouseholdShareChoice(s.Module, s.ItemId, s.Scopes))];

    private static IReadOnlyList<StoredShare> Stored(IEnumerable<HouseholdShareChoice> choices, bool forPerson) =>
        [.. choices.Select(c => new StoredShare(forPerson, c.Module, c.ItemId, c.Scopes))];

    /// <summary>The rows of one person, or the ones of the whole family (null).</summary>
    private async Task<IReadOnlyList<StoredShare>> SharesAsync(Guid householdId, Guid? userId, CancellationToken ct) =>
        Stored(Choices(await db.HouseholdShares.AsNoTracking().Where(s => s.HouseholdId == householdId && s.UserId == userId).ToListAsync(ct), userId),
            forPerson: userId is not null);

    /// <summary>Puts these in the place of the ones of the person, or of the family (null). False beyond the limit of the family.</summary>
    private async Task<bool> ReplaceSharesAsync(
        Guid householdId, Guid? userId, IReadOnlyList<HouseholdShareChoice> choices, Guid grantedBy, CancellationToken ct)
    {
        await db.HouseholdShares.Where(s => s.HouseholdId == householdId && s.UserId == userId).ExecuteDeleteAsync(ct);
        if (choices.Count > 0
            && await db.HouseholdShares.CountAsync(s => s.HouseholdId == householdId, ct) + choices.Count > Limits.MaxShares)
        {
            return false;
        }

        db.HouseholdShares.AddRange(choices.Select(c => HouseholdShare.Create(
            householdId, userId, c.Module, c.ItemId, c.Scopes.Distinct(StringComparer.Ordinal), grantedBy, time.GetUtcNow())));
        return true;
    }

    private async Task<bool> IsFullAsync(Guid householdId, DateTimeOffset now, CancellationToken ct) =>
        await db.HouseholdMembers.CountAsync(
            m => m.HouseholdId == householdId && m.RemovedAt == null && (m.Until == null || m.Until > now), ct) >= Limits.MaxMembers;

    /// <summary>Decided under the lock of the account, which everybody who enters or creates a household holds.</summary>
    private async Task<bool> IsInTooManyAsync(Guid userId, CancellationToken ct) =>
        await db.HouseholdMembers.CountAsync(m => m.UserId == userId && m.RemovedAt == null, ct) >= Limits.MaxPerAccount;

    private async Task<HouseholdStatus> InHouseholdAsync(
        Func<Task<Household?>> find, Func<Household, Task<HouseholdStatus>> change, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await find() is not { } household)
        {
            return HouseholdStatus.NotFound;
        }

        var status = await change(household);
        if (status == HouseholdStatus.Done)
        {
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            await TellAsync();
        }

        return status;
    }

    /// <summary>The household the account holds. Being in the one of someone else opens nothing here.</summary>
    private Task<HouseholdStatus> AsOwnerAsync(Guid userId, Func<Household, Task<HouseholdStatus>> change, CancellationToken ct) =>
        InHouseholdAsync(() => LockOwnAsync(db, userId, ct), change, ct);

    /// <summary>A person of the household the account holds, who is told of the change.</summary>
    private Task<HouseholdStatus> AsHolderOfAsync(
        Guid userId, Guid memberId, Func<Household, HouseholdMember, Task<HouseholdStatus>> change, CancellationToken ct) =>
        AsOwnerAsync(
            userId,
            async household =>
            {
                if (memberId == userId)
                {
                    return HouseholdStatus.OwnerMustStay;
                }

                if (await ActiveMemberAsync(db, household.Id, memberId, ct) is not { } member || member.Until <= ReturnLimit())
                {
                    return HouseholdStatus.NotFound;
                }

                _changed.Add(memberId);
                return await change(household, member);
            },
            ct);

    private async Task CloseAsync(HouseholdMember member, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        member.Remove(now);
        _changed.Add(member.UserId);

        // What was chosen for the person ends with the stay: an invite accepted later brings only what it says.
        await db.HouseholdShares.Where(s => s.HouseholdId == member.HouseholdId && s.UserId == member.UserId).ExecuteDeleteAsync(ct);
        await events.PublishAsync(new HouseholdMemberRemoved(IdGenerator.NewId(), now, member.HouseholdId, member.UserId), ct);
    }

    private async Task EndAsync(Household household, Guid actorId, ClientInfo client, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var members = await db.HouseholdMembers.Where(m => m.HouseholdId == household.Id && m.RemovedAt == null).ToListAsync(ct);
        foreach (var member in members)
        {
            await CloseAsync(member, ct);
        }

        await Pending(db, household.Id, now).ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, now), ct);
        household.Delete(now);
        await events.PublishAsync(new HouseholdDeleted(IdGenerator.NewId(), now, household.Id), ct);
        audit.Add(actorId, AuditEvents.HouseholdDeleted, client, household.Id.ToString("N"));
    }
}
