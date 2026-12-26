using System.Buffers.Text;
using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Audit;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Security;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Devices.Features.PcSharing;

/// <summary>The only answer that carries the secret.</summary>
internal sealed record PcShareLinkCreated(Guid Id, string Secret, DateTimeOffset ExpiresAt);

internal sealed record PcShareLinkSummary(Guid Id, string[] Scopes, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt);

internal sealed record PcShareLinkList(IReadOnlyList<PcShareLinkSummary> Items);

/// <summary><c>Scopes</c>: <c>control</c> (always present, even when it does not come), <c>screen</c> and <c>power</c>.</summary>
internal sealed record PcScopesRequest(string[]? Scopes);

internal sealed record AcceptPcShareLinkRequest(string? Secret);

internal sealed record PcShareAccepted(Guid PcId, string Name, string[] Scopes);

internal sealed record PcMemberSummary(Guid UserId, string DisplayName, string[] Scopes, DateTimeOffset Since, DateTimeOffset? LastUsedAt);

internal sealed record PcMemberList(IReadOnlyList<PcMemberSummary> Items);

/// <summary>
/// One step about a shared PC. <c>UserId</c> is who acted; <c>MemberId</c>, the member the owner changed or removed. <c>Action</c> and
/// <c>Outcome</c> are the codes of the audit trail.
/// </summary>
internal sealed record PcHistoryItem(
    DateTimeOffset At, string Action, string Outcome, Guid UserId, string DisplayName, Guid? MemberId, string? MemberName);

internal sealed record PcHistory(IReadOnlyList<PcHistoryItem> Items);

/// <summary>What changing the scopes of a member gave: the member, nothing (there is no such member) or the missing confirmation.</summary>
internal readonly record struct PcMemberChange(PcMemberSummary? Member, bool NeedsConfirmation = false);

/// <summary>
/// The account that paired a PC gives it to another account by a single-use link that the other person opens signed in and accepts
/// (ADR 0050), as already happens with a TV. Neither side is shown a list of accounts, and a link that cannot be accepted never says why.
/// Every change takes the row of the PC first, so two changes of the same PC never mix.
/// </summary>
internal sealed class PcSharingHandler(
    DevicesDbContext db, PairingAuditWriter audit, PcMemberAccessEnder ender, PcTargetCache cache, IAccountDirectory accounts,
    IAccountRoleDirectory roles, TimeProvider time, IOptions<DevicesModuleOptions> options)
{
    private const int SecretBytes = 32;

    private PcSharingOptions Settings => options.Value.PcSharing;

    public Task<bool> OwnsAsync(Guid userId, Guid pcId, CancellationToken cancellationToken) =>
        db.Agents.AsNoTracking().AnyAsync(a => a.Id == pcId && a.PairedBy == userId && a.RevokedAt == null, cancellationToken);

    /// <summary>No link and <c>Full</c> when the PC has as many live links as allowed; no link and not full when the PC is gone.</summary>
    public async Task<(PcShareLinkCreated? Link, bool Full)> CreateLinkAsync(
        Guid ownerId, Guid pcId, PcMemberScopes scopes, ClientInfo client, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        if (!await TryLockAsync(pcId, ownerId, cancellationToken))
        {
            return (null, false);
        }

        var now = time.GetUtcNow();
        if (await Live(pcId, now).CountAsync(cancellationToken) >= Settings.MaxLinksPerPc)
        {
            return (null, true);
        }

        var secret = RandomNumberGenerator.GetBytes(SecretBytes);
        var link = PcShareLink.Create(pcId, ownerId, scopes, SHA256.HashData(secret), now, Settings.LinkLifetime);
        db.PcShareLinks.Add(link);
        audit.Add(PairingEvents.PcShareCreated, client, agentId: pcId, userId: ownerId);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return (new PcShareLinkCreated(link.Id, Base64Url.EncodeToString(secret), link.ExpiresAt), false);
    }

    /// <summary>The links that can still be accepted, newest first.</summary>
    public async Task<PcShareLinkList> ListLinksAsync(Guid pcId, CancellationToken cancellationToken)
    {
        var links = await Live(pcId, time.GetUtcNow()).AsNoTracking()
            .OrderByDescending(l => l.CreatedAt).ThenByDescending(l => l.Id)
            .Select(l => new { l.Id, l.Scopes, l.CreatedAt, l.ExpiresAt })
            .ToListAsync(cancellationToken);
        return new([.. links.Select(l => new PcShareLinkSummary(l.Id, PcMemberScopeNames.ToWire(l.Scopes), l.CreatedAt, l.ExpiresAt))]);
    }

    /// <summary>False when this PC has no such link. Revoking a link that is over changes nothing.</summary>
    public async Task<bool> RevokeLinkAsync(Guid ownerId, Guid pcId, Guid linkId, ClientInfo client, CancellationToken cancellationToken)
    {
        if (!await db.PcShareLinks.AnyAsync(l => l.Id == linkId && l.AgentId == pcId, cancellationToken))
        {
            return false;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var now = time.GetUtcNow();
        var revoked = await db.PcShareLinks
            .Where(l => l.Id == linkId && l.UsedAt == null && l.RevokedAt == null)
            .ExecuteUpdateAsync(set => set.SetProperty(l => l.RevokedAt, now), cancellationToken);
        if (revoked == 1)
        {
            audit.Add(PairingEvents.PcShareRevoked, client, agentId: pcId, userId: ownerId);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        return true;
    }

    /// <summary>
    /// Makes the account a member of the PC and uses the link up, in one transaction, or answers null for every link that cannot be
    /// accepted.
    /// </summary>
    public async Task<PcShareAccepted?> AcceptAsync(Guid userId, string? secret, ClientInfo client, CancellationToken cancellationToken)
    {
        if (HashOf(secret) is not { } hash)
        {
            return null;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        var link = await db.PcShareLinks.AsNoTracking().SingleOrDefaultAsync(l => l.SecretHash == hash, cancellationToken);

        // Whoever created the link still has to be the owner: a PC that was removed is nobody's.
        if (link is null || link.CreatedBy == userId || !await TryLockAsync(link.AgentId, link.CreatedBy, cancellationToken))
        {
            return null;
        }

        // An account that was revoked, or no longer uses the module, brings nobody in. A paused one does: it comes back with what it had.
        if (!await StillUsesThePcAsync(link.CreatedBy, cancellationToken))
        {
            return null;
        }

        // Taking the account out is newer than this link and wins. The link stays valid for anybody else.
        var member = await db.PcMembers.IgnoreQueryFilters()
            .SingleOrDefaultAsync(m => m.AgentId == link.AgentId && m.UserId == userId, cancellationToken);
        if (member?.Admits(link.CreatedAt) == false)
        {
            return null;
        }

        // Read after the wait for the lock: a link that expired meanwhile is not accepted.
        var now = time.GetUtcNow();
        var claimed = await db.PcShareLinks
            .Where(l => l.Id == link.Id && l.UsedAt == null && l.RevokedAt == null && l.ExpiresAt > now)
            .ExecuteUpdateAsync(set => set.SetProperty(l => l.UsedAt, now).SetProperty(l => l.UsedBy, userId), cancellationToken);
        if (claimed != 1)
        {
            return null;
        }

        if (member is null)
        {
            member = PcMember.Create(link.AgentId, userId, link.Scopes, link.CreatedBy, now);
            db.PcMembers.Add(member);
        }
        else
        {
            member.Accept(link.Scopes, link.CreatedBy, now);
        }

        var name = await db.Agents.Where(a => a.Id == link.AgentId).Select(a => a.Name).SingleAsync(cancellationToken);
        audit.Add(PairingEvents.PcShareAccepted, client, agentId: link.AgentId, userId: userId);
        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        cache.Forget(userId);
        return new PcShareAccepted(link.AgentId, name, PcMemberScopeNames.ToWire(member.Scopes));
    }

    /// <summary>
    /// The list of who uses a module always has the accounts from before the modules were granted one by one, so an active account also has
    /// to hold it now. A paused one holds nothing until it comes back, and is told apart by having no module at all.
    /// </summary>
    private async Task<bool> StillUsesThePcAsync(Guid userId, CancellationToken cancellationToken)
    {
        if (!(await roles.ListWithModuleAsync(AccessPermissions.PcModule, cancellationToken)).Any(a => a.UserId == userId))
        {
            return false;
        }

        if (await HoldsAsync(AccessPermissions.PcModule))
        {
            return true;
        }

        foreach (var module in AccessPermissions.Modules)
        {
            if (await HoldsAsync(module))
            {
                return false;
            }
        }

        return true;

        async Task<bool> HoldsAsync(string module) =>
            (await accounts.WithPermissionAsync(module, cancellationToken)).Any(a => a.UserId == userId);
    }

    public async Task<PcMemberList> ListMembersAsync(Guid pcId, CancellationToken cancellationToken)
    {
        var members = await db.PcMembers.AsNoTracking().Where(m => m.AgentId == pcId)
            .OrderBy(m => m.AddedAt).ThenBy(m => m.UserId).ToListAsync(cancellationToken);
        var names = await NamesAsync(members.Select(m => m.UserId), cancellationToken);
        return new([.. members.Select(m => Summary(m, names))]);
    }

    /// <summary>
    /// Replaces the scopes of a member. Giving more asks for <paramref name="confirmed"/>, like creating a link; giving less protects the
    /// owner and asks for nothing.
    /// </summary>
    public async Task<PcMemberChange> ChangeMemberAsync(
        Guid ownerId, Guid pcId, Guid memberId, PcMemberScopes scopes, Func<Task<bool>> confirmed, ClientInfo client, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(confirmed);

        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        if (await LockMemberAsync(pcId, ownerId, memberId, cancellationToken) is not { } member)
        {
            return default;
        }

        var before = member.Scopes;
        if ((scopes & ~before) != PcMemberScopes.None && !await confirmed())
        {
            return new PcMemberChange(null, NeedsConfirmation: true);
        }

        if (scopes != before)
        {
            member.Change(scopes);
            audit.Add(PairingEvents.PcMemberChanged, client, agentId: pcId, userId: ownerId, subjectUserId: memberId);
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            if ((before & ~scopes) != PcMemberScopes.None)
            {
                await ender.NarrowAsync(memberId, pcId, !scopes.HasFlag(PcMemberScopes.Power));
            }
            else
            {
                cache.Forget(memberId);
            }
        }

        return new PcMemberChange(Summary(member, await NamesAsync([memberId], cancellationToken)));
    }

    /// <summary>The owner takes the access away. False when there is no such member.</summary>
    public async Task<bool> RemoveMemberAsync(Guid ownerId, Guid pcId, Guid memberId, ClientInfo client, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        return await LockMemberAsync(pcId, ownerId, memberId, cancellationToken) is { } member
            && await EndAsync(member, PairingEvents.PcMemberRemoved, ownerId, client, transaction.CommitAsync, cancellationToken);
    }

    /// <summary>The member leaves. False when the account is not a member of the PC.</summary>
    public async Task<bool> LeaveAsync(Guid userId, Guid pcId, ClientInfo client, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        return await LockMemberAsync(pcId, null, userId, cancellationToken) is { } member
            && await EndAsync(member, PairingEvents.PcMemberLeft, userId, client, transaction.CommitAsync, cancellationToken);
    }

    private async Task<bool> EndAsync(
        PcMember member, string auditEvent, Guid actorId, ClientInfo client, Func<CancellationToken, Task> commit, CancellationToken cancellationToken)
    {
        member.Remove(time.GetUtcNow());
        audit.Add(
            auditEvent, client, agentId: member.AgentId, userId: actorId, subjectUserId: actorId == member.UserId ? null : member.UserId);
        await db.SaveChangesAsync(cancellationToken);
        await commit(cancellationToken);
        await ender.EndAsync(member.UserId, member.AgentId);
        return true;
    }

    /// <summary>
    /// What happened to the sharing of this PC and what its members did on it, newest first, for its owner. Mouse, keys and text are not
    /// in the trail of anybody.
    /// </summary>
    public async Task<PcHistory> HistoryAsync(Guid ownerId, Guid pcId, CancellationToken cancellationToken)
    {
        var rows = await db.PairingAudit.AsNoTracking()
            .Where(a => a.AgentId == pcId && a.UserId != null
                && (PairingEvents.PcSharing.Contains(a.Event) || (a.UserId != ownerId && a.Event.StartsWith("pc_"))))
            .OrderByDescending(a => a.OccurredAt).ThenByDescending(a => a.Id)
            .Take(Settings.HistoryItems)
            .Select(a => new { a.OccurredAt, a.Event, UserId = a.UserId!.Value, a.SubjectUserId })
            .ToListAsync(cancellationToken);
        var names = await NamesAsync(rows.SelectMany(r => new[] { r.UserId, r.SubjectUserId ?? r.UserId }), cancellationToken);
        return new([.. rows.Select(r => new PcHistoryItem(
            r.OccurredAt,
            DevicesAuditActions.ToAction(r.Event),
            DevicesAuditNormalizer.OutcomeOf(r.Event) == UniOver.SharedKernel.Audit.AuditOutcome.Success ? "success" : "failure",
            r.UserId,
            names.GetValueOrDefault(r.UserId, string.Empty),
            r.SubjectUserId,
            r.SubjectUserId is { } subject ? names.GetValueOrDefault(subject, string.Empty) : null))]);
    }

    private IQueryable<PcShareLink> Live(Guid pcId, DateTimeOffset now) =>
        db.PcShareLinks.Where(l => l.AgentId == pcId && l.UsedAt == null && l.RevokedAt == null && l.ExpiresAt > now);

    /// <summary>Holds the row of the PC until the end of the transaction. False when it is not of this account or was removed.</summary>
    private async Task<bool> TryLockAsync(Guid pcId, Guid ownerId, CancellationToken cancellationToken) =>
        (await db.Database.SqlQuery<int>(
            $"""SELECT 1 AS "Value" FROM "devices"."agents" WHERE id = {pcId} AND paired_by = {ownerId} AND revoked_at IS NULL FOR UPDATE""")
            .ToListAsync(cancellationToken)).Count > 0;

    /// <summary>The member, read after the row of the PC is held. With <paramref name="ownerId"/>, only in a PC of that account.</summary>
    private async Task<PcMember?> LockMemberAsync(Guid pcId, Guid? ownerId, Guid memberId, CancellationToken cancellationToken)
    {
        if (ownerId is { } owner)
        {
            if (!await TryLockAsync(pcId, owner, cancellationToken))
            {
                return null;
            }
        }
        else
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"""SELECT id FROM "devices"."agents" WHERE id = {pcId} FOR UPDATE""", cancellationToken);
        }

        return await db.PcMembers.SingleOrDefaultAsync(m => m.AgentId == pcId && m.UserId == memberId, cancellationToken);
    }

    private async Task<Dictionary<Guid, string>> NamesAsync(IEnumerable<Guid> userIds, CancellationToken cancellationToken)
    {
        var ids = userIds.Distinct().ToList();
        return ids.Count == 0
            ? []
            : (await accounts.NamesAsync(ids, cancellationToken)).ToDictionary(a => a.UserId, a => a.DisplayName);
    }

    private static PcMemberSummary Summary(PcMember member, Dictionary<Guid, string> names) => new(
        member.UserId, names.GetValueOrDefault(member.UserId, string.Empty), PcMemberScopeNames.ToWire(member.Scopes), member.AddedAt, member.LastUsedAt);

    /// <summary>Null when the text does not have the shape of one of our secrets.</summary>
    private static byte[]? HashOf(string? secret)
    {
        if (string.IsNullOrWhiteSpace(secret) || secret.Length > SecretBytes * 2)
        {
            return null;
        }

        try
        {
            var bytes = Base64Url.DecodeFromChars(secret);
            return bytes.Length == SecretBytes ? SHA256.HashData(bytes) : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }
}

/// <summary>
/// Deletes, longer ago than <see cref="PcSharingOptions.RetentionDays"/>, the links and the memberships that ended, and what is left of a
/// removed PC; and the shutdowns whose hour has passed. Runs in the daily retention service that already exists.
/// </summary>
internal static class PcSharingCleanup
{
    public const string JobName = "devices_pc_sharing";

    public static async Task<long> RunAsync(DevicesDbContext db, TimeProvider time, TimeSpan retention, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(time);

        var cutoff = time.GetUtcNow() - retention;
        var removedPcs = db.Agents.Where(a => a.RevokedAt < cutoff).Select(a => a.Id);
        var links = await db.PcShareLinks
            .Where(l => l.ExpiresAt < cutoff || l.UsedAt < cutoff || l.RevokedAt < cutoff || removedPcs.Contains(l.AgentId))
            .ExecuteDeleteAsync(cancellationToken);
        var forgotten = time.GetUtcNow() - PcControl.PcPowerCountdowns.Lifetime;
        links += await db.PcMemberShutdowns.Where(s => s.Due < forgotten).ExecuteDeleteAsync(cancellationToken);
        return links + await db.PcMembers.IgnoreQueryFilters()
            .Where(m => m.RemovedAt < cutoff || removedPcs.Contains(m.AgentId))
            .ExecuteDeleteAsync(cancellationToken);
    }

    public static IServiceCollection AddPcSharing(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.AddSingleton<PcHeldInputs>();
        services.AddSingleton<Contracts.Agents.IAgentPresenceListener>(sp => sp.GetRequiredService<PcHeldInputs>());
        services.AddSingleton<PcMemberUse>();
        services.AddScoped<PcMemberShutdowns>();
        services.AddScoped<PcMemberAccessEnder>();
        services.AddScoped<Identity.Contracts.IUserAccessListener, PcMemberAccessListener>();
        services.AddScoped<PcSharingHandler>();
        services.AddSingleton(new AuditPurgeJob(
            JobName,
            async (provider, cancellationToken) => await RunAsync(
                provider.GetRequiredService<DevicesDbContext>(),
                provider.GetRequiredService<TimeProvider>(),
                provider.GetRequiredService<IOptions<DevicesModuleOptions>>().Value.PcSharing.Retention,
                cancellationToken)));
        return services;
    }
}
