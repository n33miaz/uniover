using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;
using static UniOver.Modules.Identity.Features.Households.HouseholdServiceQueries;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>The invites of a household: made, listed, revoked, previewed and accepted.</summary>
internal sealed partial class HouseholdService
{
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
                // Checked again: the wait for the lock may outlast a chosen date. The end is computed with the same instant.
                var now = time.GetUtcNow();
                if (!FamilyLengths.TryParse(request.Length, now, zone, out length))
                {
                    return HouseholdStatus.InvalidLength;
                }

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
            from i in Open(db.HouseholdInvites.AsNoTracking(), now)
            join h in db.Households on i.HouseholdId equals h.Id
            where i.TokenHash == hash && h.DeletedAt == null
            select new { Invite = i, Household = h }).SingleOrDefaultAsync(ct);
        if (found is null)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        var (invite, household) = (found.Invite, found.Household);
        var ofFamily = invite.Kind == HouseholdKinds.Family ? await shares.ReadAsync(household.Id, userId: null, ct) : [];
        var own = HouseholdShareStore.ChoicesOf(invite);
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

        var (status, joined) = await JoinAsync(userId, SecretTokens.Hash(token), client, ct);
        if (status != HouseholdStatus.Done)
        {
            return (status, default);
        }

        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        _changed.Add(userId);
        await TellAsync();
        return (status, joined!.Household.Id);
    }

    /// <summary>
    /// Spends the invite and puts the account in the household, with what the invite says. Runs inside the caller's transaction, which
    /// already holds the account row, or creates it, and is saved by it.
    /// </summary>
    public async Task<(HouseholdStatus Status, HouseholdJoined? Joined)> JoinAsync(
        Guid userId, byte[]? tokenHash, ClientInfo client, CancellationToken ct)
    {
        // A closed invite is refused here, so it never holds the household.
        if (tokenHash is null
            || await Open(db.HouseholdInvites.AsNoTracking(), time.GetUtcNow()).SingleOrDefaultAsync(i => i.TokenHash == tokenHash, ct) is not { } invite
            || await LockAsync(db, invite.HouseholdId, ct) is not { } household)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        // Read under the household lock: a membership that ended after this invite was created needs a newer one.
        // The invite stays valid for anybody else. So is the clock: the wait for the lock may outlast the invite.
        var now = time.GetUtcNow();
        var member = await db.HouseholdMembers.SingleOrDefaultAsync(m => m.HouseholdId == household.Id && m.UserId == userId, ct);
        var endedAt = member?.RemovedAt ?? (member?.HasEnded(now) == true ? member.Until : null);
        if (endedAt >= invite.CreatedAt)
        {
            return (HouseholdStatus.InviteInvalid, null);
        }

        // The conditional update decides, not the read above: of two people with the same link, one finds no row.
        var claimed = await Open(db.HouseholdInvites, now)
            .Where(i => i.Id == invite.Id)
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
        if (!await shares.ReplaceAsync(household.Id, userId, HouseholdShareStore.ChoicesOf(invite), invite.CreatedBy, ct))
        {
            return (HouseholdStatus.TooManyShares, null);
        }

        audit.Add(userId, AuditEvents.HouseholdInviteAccepted, client, $"{Detail(invite.Id, household.Id)}|{UntilText(member.Until)}");
        return (HouseholdStatus.Done, new HouseholdJoined(household, now));
    }
}
