using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// Mantém a marca de "já teve filiação e foi retirada" (<see cref="TvMemberOptOut"/>) coerente com as filiações. Toda
/// gravação de filiação (trocar os membros de uma TV, apagar a TV, aprovar um computador já com membros) passa por aqui,
/// dentro da MESMA transação da mudança: a marca nunca fica para trás nem aparece sem a filiação ter saído.
/// </summary>
internal static class TvMembershipLedger
{
    private const string LockKey = "uniover:tv-members";

    private const string PersonKey = "person=";

    /// <summary>
    /// Serializa as gravações de filiação (bloqueio de transação do Postgres, solto no commit ou no rollback). Sem ele,
    /// duas remoções simultâneas de filiações da mesma conta enxergam, cada uma, a filiação que a outra está tirando e
    /// nenhuma grava a marca: a conta ficaria sem filiação e sem marca, e a versão anterior lhe devolveria a TV padrão. Mudar
    /// filiação é ação rara do administrador, então a fila não custa nada, e um bloqueio único não tem como travar em ciclo.
    /// </summary>
    public static Task LockAsync(TvDbContext db, CancellationToken cancellationToken) =>
        db.Database.ExecuteSqlInterpolatedAsync($"SELECT pg_advisory_xact_lock(hashtextextended({LockKey}, 0))", cancellationToken);

    /// <summary>
    /// Ajusta as marcas para a mudança de filiação da TV <paramref name="tvId"/>, que o chamador grava no mesmo
    /// <c>SaveChanges</c>: quem entra perde a marca; quem sai sem outra filiação ganha uma. Só vale com o bloqueio de
    /// <see cref="LockAsync"/> já tomado, que garante a leitura das filiações que outras gravações já confirmaram.
    /// </summary>
    public static async Task ReconcileAsync(
        TvDbContext db,
        Guid tvId,
        IReadOnlyCollection<Guid> removed,
        IReadOnlyCollection<Guid> added,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(removed);
        ArgumentNullException.ThrowIfNull(added);

        if (added.Count > 0)
        {
            var returning = added.ToArray();
            db.TvMemberOptOuts.RemoveRange(await db.TvMemberOptOuts.Where(o => returning.Contains(o.UserId)).ToListAsync(cancellationToken));
        }

        if (removed.Count == 0)
        {
            return;
        }

        // A TV em mudança fica de fora da conta: nela a pessoa está saindo (a linha ainda existe até o SaveChanges).
        var leaving = removed.ToArray();
        var staying = await db.TvMembers.AsNoTracking()
            .Where(m => m.TvId != tvId && leaving.Contains(m.UserId))
            .Select(m => m.UserId)
            .Distinct()
            .ToListAsync(cancellationToken);
        var lost = leaving.Except(staying).ToArray();
        if (lost.Length == 0)
        {
            return;
        }

        var marked = await db.TvMemberOptOuts.AsNoTracking()
            .Where(o => lost.Contains(o.UserId))
            .Select(o => o.UserId)
            .ToListAsync(cancellationToken);
        db.TvMemberOptOuts.AddRange(lost.Except(marked).Select(userId => TvMemberOptOut.Create(userId, now)));
    }

    /// <summary>
    /// Records, per TV, who a person took out and forgets who came back, in the same <c>SaveChanges</c> as the change. Not for
    /// a deleted TV, where there is nothing left to stay out of. Only valid under the lock of <see cref="LockAsync"/>.
    /// </summary>
    public static async Task TrackRemovalsAsync(
        TvDbContext db, Guid tvId, IReadOnlyCollection<Guid> removed, IReadOnlyCollection<Guid> added, DateTimeOffset now, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(removed);
        ArgumentNullException.ThrowIfNull(added);

        // Whoever is leaving was a member, and coming in erased any older row: no key can repeat.
        var changed = removed.Concat(added).ToArray();
        await db.TvMemberRemovals.Where(r => r.TvId == tvId && changed.Contains(r.UserId)).ExecuteDeleteAsync(cancellationToken);
        db.TvMemberRemovals.AddRange(removed.Select(userId => TvMemberRemoval.Create(tvId, userId, now)));
    }

    /// <summary>
    /// Forgets that these accounts chose the TV as their default, because they no longer see it. A deleted TV needs none of this: its
    /// rows go with it. Only valid under the lock of <see cref="LockAsync"/>.
    /// </summary>
    public static Task ForgetChoicesAsync(TvDbContext db, Guid tvId, IReadOnlyCollection<Guid> userIds, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(userIds);

        return db.TvAccountDefaults.Where(d => d.TvId == tvId && userIds.Contains(d.UserId)).ExecuteDeleteAsync(cancellationToken);
    }

    /// <summary>
    /// Writes one audit entry per membership added or removed, in the same <c>SaveChanges</c> as the change. It goes straight to
    /// the table because the daily limit of the trail must never hide a change of access.
    /// </summary>
    /// <param name="actor">Who made the change; null when no account did.</param>
    public static void Record(
        TvDbContext db, string command, IEnumerable<TvMember> members, Guid? actor, ClientInfo? client, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(members);

        db.CommandAudit.AddRange(members.Select(m => CommandAuditEntry.Create(
            actor ?? Guid.Empty, null, command, DetailOf(m), ok: true, errorCode: null, latencyMs: null,
            client ?? new ClientInfo(null, null), now, m.TvId)));
    }

    /// <summary>The start of the detail of every entry about this account. It ends in a space, so it matches the whole id.</summary>
    public static string PersonPrefix(Guid userId) => $"{PersonKey}{userId} ";

    /// <summary>The account a membership entry is about; null for every other command.</summary>
    public static Guid? PersonOf(CommandAuditEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);

        return entry.Command is TvCommandNames.MemberAdd or TvCommandNames.MemberRemove
            && entry.Detail?.Split(' ')[0] is { } first && first.StartsWith(PersonKey, StringComparison.Ordinal)
            && Guid.TryParse(first.AsSpan(PersonKey.Length), out var userId)
                ? userId
                : null;
    }

    private static string DetailOf(TvMember member) =>
        $"{PersonPrefix(member.UserId)}source={member.Source}" + (member.GrantedBy is { } grantor ? $" granted-by={grantor}" : string.Empty);
}
