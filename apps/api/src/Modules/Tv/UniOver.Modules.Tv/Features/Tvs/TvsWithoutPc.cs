using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Tvs;

internal static partial class TvWithoutPcValidator
{
    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex Hash();

    /// <summary>What a device calls itself may carry its IPv4, IPv6 or MAC, and none of them is stored.</summary>
    [GeneratedRegex(
        @"\d{1,3}(\.\d{1,3}){3}|([0-9a-f]{1,4}:){2}|::|([0-9a-f]{2}-){5}[0-9a-f]{2}|\b[0-9a-f]{12}\b",
        RegexOptions.IgnoreCase)]
    private static partial Regex NetworkAddress();

    public static Dictionary<string, string[]> Validate(CreateTvRequest request, out string? name)
    {
        var errors = BindAgentValidator.ValidateName(request.Name, out name);
        if (errors.Count == 0 && (name is null || NetworkAddress().IsMatch(name)))
        {
            errors["name"] = ["Dê um nome à TV, sem endereço de rede."];
        }

        if (!ShortcutFamily.Kinds.Contains(request.Family, StringComparer.Ordinal))
        {
            errors["family"] = ["Tipo de TV desconhecido."];
        }

        if (request.DeviceHash is not { } hash || !Hash().IsMatch(hash))
        {
            errors["deviceHash"] = ["A identificação da TV deve ter 64 caracteres hexadecimais minúsculos."];
        }

        return errors;
    }
}

/// <summary>
/// The TVs an account registers from the app, with no PC. The account owns them by itself, and the server never reaches them: it
/// keeps who uses the TV and how its screen looks.
/// </summary>
internal sealed class TvsWithoutPcHandler(
    TvDbContext db, ITvOwnership ownership, ManageTvsHandler tvs, ITvCommandAudit audit, TimeProvider time,
    IOptions<TvModuleOptions> options)
{
    public const string PhoneOutdated = "phone-outdated";
    public const string PersonRemoved = "person-removed";

    /// <summary>
    /// An app that does not follow a joined record was given this list. It may link its pairing to any TV without a PC in it, and
    /// nothing tells the server when it does. Writes once for each TV.
    /// </summary>
    public async Task SeenByAppThatForgetsAsync(IReadOnlyList<ListedTv> listed, CancellationToken cancellationToken)
    {
        Guid[] ids = [.. listed.Where(l => l.Tv.AgentSlug is null && l.Tv.PhonesFollow).Select(l => l.Tv.Id)];
        if (ids.Length > 0)
        {
            await db.Tvs.Where(t => ids.Contains(t.Id)).ExecuteUpdateAsync(set => set.SetProperty(t => t.PhonesFollow, false), cancellationToken);
        }
    }

    public async Task<IReadOnlyList<TvJoined>> JoinedIntoAsync(IReadOnlyList<ListedTv> listed, CancellationToken cancellationToken)
    {
        Guid[] ids = [.. listed.Select(l => l.Tv.Id)];
        return await db.TvJoins.AsNoTracking().Where(j => ids.Contains(j.IntoId)).OrderBy(j => j.FromId)
            .Select(j => new TvJoined(j.FromId, j.IntoId)).ToListAsync(cancellationToken);
    }

    /// <summary>
    /// With <c>Known</c> nothing was saved: the hash found a TV of the account, and the person says whether it is the same. With
    /// neither, the account has as many of these TVs as allowed.
    /// </summary>
    public async Task<(TvSummary? Tv, Guid? Known)> RegisterAsync(
        string name, string family, string deviceHash, bool separate, bool phonesFollow, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        // Two phones registering the same TV at once: the second one finds the first.
        await TvMembershipLedger.LockAsync(db, cancellationToken);
        if (!separate && await FindAsync(deviceHash, origin.UserId, cancellationToken) is { } known)
        {
            return (null, known);
        }

        if (await db.Tvs.CountAsync(t => t.AgentSlug == null && t.OwnerId == origin.UserId, cancellationToken)
            >= options.Value.MaxTvsWithoutPcPerAccount)
        {
            return (null, null);
        }

        var now = time.GetUtcNow();
        var tv = ConfiguredTv.CreateWithoutPc(name, family, deviceHash, origin.UserId, now, phonesFollow);
        db.Tvs.Add(tv);
        await RecordAsync(TvCommandNames.Add, tv, $"kind={family}", origin, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return (tvs.ToSummary(tv), null);
    }

    /// <summary>
    /// The owner confirmed that both records are the same TV. The one of the PC stays, with its settings, and receives what the other
    /// had: the people, the open links, who opens on it, the layout and the apps it lacks. Where the other went is kept.
    /// </summary>
    /// <returns>
    /// The error <c>missing</c> when one of them is not a TV of the account; <c>not-the-same</c> when the two cannot be one;
    /// <see cref="PhoneOutdated"/> when some phone could forget the TV; <see cref="PersonRemoved"/> when someone uses the TV of the
    /// phone and was taken out of the one of the PC: joining would either end an access or give back one that was taken.
    /// </returns>
    public async Task<(TvSummary? Tv, string? Error)> MergeAsync(Guid fromId, Guid intoId, TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        var userId = origin.UserId;
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);
        // Always in the same order, so that two merges never wait for each other.
        foreach (var id in new[] { fromId, intoId }.Order())
        {
            await TvRowLock.LockAsync(db, id, cancellationToken);
        }

        var owned = await ownership.OwnedAmongAsync(userId, [fromId, intoId], cancellationToken);
        var from = await db.Tvs.SingleOrDefaultAsync(t => t.Id == fromId, cancellationToken);
        var into = await db.Tvs.SingleOrDefaultAsync(t => t.Id == intoId, cancellationToken);
        if (from is null || into is null || !owned.Contains(fromId) || !owned.Contains(intoId))
        {
            return (null, "missing");
        }

        // Two families are two TVs. With the PC away its kind is not known, and the word of the owner is enough.
        if (from.AgentSlug is not null || into.AgentSlug is null || (tvs.ToSummary(into).Kind is { } kind && kind != from.Family))
        {
            return (null, "not-the-same");
        }

        if (!from.PhonesFollow)
        {
            return (null, PhoneOutdated);
        }

        if (await db.TvMembers.AnyAsync(
            m => m.TvId == fromId && db.TvMemberRemovals.Any(r => r.TvId == intoId && r.UserId == m.UserId)
                && !db.TvMembers.Any(o => o.TvId == intoId && o.UserId == m.UserId), cancellationToken))
        {
            return (null, PersonRemoved);
        }

        var now = time.GetUtcNow();
        await MoveMembersAsync(fromId, intoId, origin, now, cancellationToken);
        await MoveRemovalsAsync(fromId, intoId, cancellationToken);
        await db.TvAccountDefaults
            .Where(d => d.TvId == fromId && (d.UserId == userId || db.TvMembers.Any(m => m.TvId == intoId && m.UserId == d.UserId)))
            .ExecuteUpdateAsync(set => set.SetProperty(d => d.TvId, intoId), cancellationToken);
        await db.TvShareLinks.Where(l => l.TvId == fromId).ExecuteUpdateAsync(set => set.SetProperty(l => l.TvId, intoId), cancellationToken);
        await db.TvLayouts.Where(l => l.TvId == fromId && !db.TvLayouts.Any(o => o.TvId == intoId))
            .ExecuteUpdateAsync(set => set.SetProperty(l => l.TvId, intoId), cancellationToken);
        var last = await db.Shortcuts.Where(s => s.TvId == intoId).MaxAsync(s => (int?)s.Position, cancellationToken) ?? 0;
        await db.Shortcuts
            .Where(s => s.TvId == fromId && !db.Shortcuts.Any(o => o.TvId == intoId && o.Package == s.Package))
            .ExecuteUpdateAsync(set => set.SetProperty(s => s.TvId, intoId).SetProperty(s => s.Position, s => s.Position + last), cancellationToken);
        await ManageTvsHandler.DeleteDataAsync(db, fromId, cancellationToken);

        into.TakeDeviceOf(from, userId, now);
        db.Tvs.Remove(from);
        db.TvJoins.Add(TvJoin.Create(fromId, intoId, from.Name, now));
        db.TvRemovalAudit.Add(TvRemovalAuditEntry.Create(fromId, userId, string.Empty, from.Family!, origin.Client, now));
        await RecordAsync(TvCommandNames.Remove, from, $"kind={from.Family} merged-into={intoId}", origin, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return (tvs.ToSummary(into), null);
    }

    /// <summary>Saves, so that what follows in the transaction already reads the members of the TV that stays.</summary>
    private async Task MoveMembersAsync(Guid fromId, Guid intoId, TvCommandOrigin origin, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var members = await db.TvMembers.Where(m => m.TvId == fromId).ToListAsync(cancellationToken);
        var settled = await db.TvMembers.Where(m => m.TvId == intoId).Select(m => m.UserId).ToListAsync(cancellationToken);
        var entering = members.Where(m => !settled.Contains(m.UserId))
            .Select(m => TvMember.Create(intoId, m.UserId, now, m.Source, m.GrantedBy)).ToList();
        db.TvMembers.RemoveRange(members);
        db.TvMembers.AddRange(entering);
        TvMembershipLedger.Record(db, TvCommandNames.MemberRemove, members, origin.UserId, origin.Client, now);
        TvMembershipLedger.Record(db, TvCommandNames.MemberAdd, entering, origin.UserId, origin.Client, now);
        await TvMembershipLedger.ReconcileAsync(
            db, fromId, [.. members.Select(m => m.UserId).Except(entering.Select(m => m.UserId))], [], now, cancellationToken);
        await db.SaveChangesAsync(cancellationToken);
    }

    /// <summary>
    /// The links that move are still refused to whoever was taken out after they were created. Of two marks of an account the latest
    /// stays, and a member of the TV that stays gets none.
    /// </summary>
    private async Task MoveRemovalsAsync(Guid fromId, Guid intoId, CancellationToken cancellationToken)
    {
        await db.TvMemberRemovals
            .Where(r => r.TvId == intoId
                && db.TvMemberRemovals.Any(o => o.TvId == fromId && o.UserId == r.UserId && o.RemovedAt > r.RemovedAt))
            .ExecuteDeleteAsync(cancellationToken);
        await db.TvMemberRemovals
            .Where(r => r.TvId == fromId
                && !db.TvMemberRemovals.Any(o => o.TvId == intoId && o.UserId == r.UserId)
                && !db.TvMembers.Any(m => m.TvId == intoId && m.UserId == r.UserId))
            .ExecuteUpdateAsync(set => set.SetProperty(r => r.TvId, intoId), cancellationToken);
    }

    /// <summary>A TV of the account with this hash, the one of a PC first.</summary>
    private async Task<Guid?> FindAsync(string deviceHash, Guid userId, CancellationToken cancellationToken)
    {
        var same = await db.Tvs.AsNoTracking().Where(t => t.DeviceHash == deviceHash)
            .OrderBy(t => t.AgentSlug == null).ThenBy(t => t.CreatedAt).Select(t => t.Id).ToListAsync(cancellationToken);
        var owned = await ownership.OwnedAmongAsync(userId, same, cancellationToken);
        return same.Where(owned.Contains).Select(id => (Guid?)id).FirstOrDefault();
    }

    /// <summary>Saves the pending changes together with the trail.</summary>
    private Task RecordAsync(
        string command, ConfiguredTv tv, string detail, TvCommandOrigin origin, DateTimeOffset now, CancellationToken cancellationToken) =>
        audit.RecordAsync(
            CommandAuditEntry.Create(
                origin.UserId, null, command, detail, ok: true, errorCode: null, latencyMs: null, origin.Client, now, tv.Id),
            cancellationToken);
}
