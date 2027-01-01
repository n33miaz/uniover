using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Tv.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>Who may use a TV besides its owner.</summary>
internal sealed partial class ManageTvsHandler
{
    public async Task<TvMembersResponse?> MembersAsync(Guid id, CancellationToken cancellationToken)
    {
        if (!await db.Tvs.AnyAsync(t => t.Id == id, cancellationToken))
        {
            return null;
        }

        var users = await db.TvMembers.AsNoTracking().Where(m => m.TvId == id).OrderBy(m => m.UserId).Select(m => m.UserId).ToListAsync(cancellationToken);
        return await WithNamesAsync(users, cancellationToken);
    }

    private async Task<TvMembersResponse> WithNamesAsync(List<Guid> members, CancellationToken cancellationToken)
    {
        IReadOnlyList<AccountName> names = members.Count == 0 ? [] : await accounts.NamesAsync(members, cancellationToken);
        return new TvMembersResponse(members, [.. names.Select(n => new TvMemberName(n.UserId, n.DisplayName))]);
    }

    public async Task<TvMembersResponse?> ReplaceMembersAsync(Guid id, IReadOnlyList<Guid>? userIds, CancellationToken cancellationToken) =>
        (await ReplaceMembersAsync(id, userIds, mayAdd: true, origin: null, cancellationToken)).Members;

    /// <summary>
    /// Without <paramref name="mayAdd"/> the list may only shrink: an id that is not a member yet refuses the whole request, and
    /// no account is looked up, so the answer says nothing about which accounts exist.
    /// </summary>
    /// <param name="origin">Who asked, for the trail and as the grantor; null when no account did.</param>
    public async Task<(TvMembersResponse? Members, bool AdditionRefused)> ReplaceMembersAsync(
        Guid id, IReadOnlyList<Guid>? userIds, bool mayAdd, TvCommandOrigin? origin, CancellationToken cancellationToken)
    {
        if (userIds is null || userIds.Count != userIds.Distinct().Count())
        {
            return (null, false);
        }

        // O que sai e o que entra é calculado sobre as filiações lidas já sob o bloqueio, para a marca de "retirada" sair
        // certa mesmo com outra gravação de filiação ao mesmo tempo. Quem continua na TV não é regravado.
        await using var transaction = await db.Database.BeginTransactionAsync(cancellationToken);
        await TvMembershipLedger.LockAsync(db, cancellationToken);

        var memberTv = await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (memberTv is null || await db.IsJoinedAsync(id, cancellationToken))
        {
            return (null, false);
        }

        var current = await db.TvMembers.Where(m => m.TvId == id).ToListAsync(cancellationToken);
        var wanted = userIds.ToHashSet();
        var present = current.Select(m => m.UserId).ToHashSet();
        var removed = current.Where(m => !wanted.Contains(m.UserId)).ToList();
        var added = userIds.Where(userId => !present.Contains(userId)).ToList();
        if (added.Count > 0 && !mayAdd)
        {
            return (null, true);
        }

        var now = time.GetUtcNow();
        db.TvMembers.RemoveRange(removed);
        var entering = added.Select(userId => TvMember.Create(id, userId, now, TvMemberSources.Manual, origin?.UserId)).ToList();
        db.TvMembers.AddRange(entering);
        TvMembershipLedger.Record(db, TvCommandNames.MemberRemove, removed, origin?.UserId, origin?.Client, now);
        TvMembershipLedger.Record(db, TvCommandNames.MemberAdd, entering, origin?.UserId, origin?.Client, now);
        await TvMembershipLedger.ReconcileAsync(db, id, [.. removed.Select(m => m.UserId)], added, now, cancellationToken);
        await TvMembershipLedger.TrackRemovalsAsync(db, id, [.. removed.Select(m => m.UserId)], added, now, cancellationToken);
        await ForgetChoicesAsync(memberTv, removed, cancellationToken);
        if (removed.Count > 0)
        {
            // Quem saiu da TV deixa de levar teclas dela pelo canal direto (que não passa pela API a cada tecla): o aviso sai na outbox,
            // na mesma transação da filiação, e o Devices o repete até fechar o canal.
            await PublishAccessRemovedAsync(memberTv.AgentSlug, [.. removed.Select(m => m.UserId)], cancellationToken);
        }

        await db.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return (await WithNamesAsync([.. userIds.Order()], cancellationToken), false);
    }

    /// <summary>The owner of the TV still sees it after leaving its members, so its choice stays.</summary>
    private async Task ForgetChoicesAsync(ConfiguredTv tv, List<TvMember> removed, CancellationToken cancellationToken)
    {
        var blind = new List<Guid>(removed.Count);
        foreach (var userId in removed.Select(m => m.UserId))
        {
            if (tv.AgentSlug is null ? tv.OwnerId != userId : !await agents.WasPairedByAsync(userId, tv.AgentSlug, cancellationToken))
            {
                blind.Add(userId);
            }
        }

        if (blind.Count > 0)
        {
            await TvMembershipLedger.ForgetChoicesAsync(db, tv.Id, blind, cancellationToken);
        }
    }
}
