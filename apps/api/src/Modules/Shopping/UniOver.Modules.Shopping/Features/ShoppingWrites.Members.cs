using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Audit;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.Modules.Shopping.Features;

internal static partial class ShoppingWrites
{
    /// <summary>
    /// Quem entrou como membro pode sair. A conta recebe de imediato outro grupo vazio, sem depender da próxima leitura.
    /// </summary>
    private static async Task<IResult> LeaveGroupAsync(
        MemberRequest? request,
        ICurrentUser current,
        ShoppingWriter writer,
        ShoppingGroupService groups,
        ShoppingDbContext db,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        // O reenvio chega depois de a pessoa já estar no grupo novo, e a operação ficou anotada no antigo: o escritor a
        // tomaria por operação de outro grupo. Por isso a operação já aplicada por esta conta é respondida aqui.
        if (await db.Operations.AsNoTracking().AnyAsync(x => x.Id == request.OperationId && x.ActorUserId == actor, cancellationToken))
        {
            return await groups.GetForUserAsync(actor, cancellationToken) is { } now ? TypedResults.Ok(now.ToResponse()) : ShoppingProblems.NotFound();
        }

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, ReplayAsync, cancellationToken, aboutPeople: true);

        Task<IResult> ReplayAsync(Guid groupId, CancellationToken _) =>
            Task.FromResult<IResult>(TypedResults.Ok(new GroupResponse(groupId, actor, true)));

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            if (scope.IsOwner)
            {
                return Reject(ShoppingProblems.Invalid("group", "Quem criou o grupo não pode sair dele."));
            }

            var member = await db.Members.SingleOrDefaultAsync(x => x.GroupId == scope.GroupId && x.UserId == actor && x.DeletedAt == null, ct);
            if (member is null)
            {
                // The list of a family is used without being in the group: it is left in the family.
                return Reject(ShoppingProblems.NotFound());
            }

            var own = await MoveToOwnGroupAsync(db, scope, member, ct);
            return WriteStep.Done(TypedResults.Ok(new GroupResponse(own.Id, actor, true)));
        }
    }

    /// <summary>
    /// Tira a pessoa do grupo e lhe dá, na mesma transação, um grupo só dela, vazio. Assim uma escrita offline que chegar
    /// depois não recria a participação no grupo antigo nem fica sem destino. A lápide é gravada antes da participação
    /// nova: as duas têm a mesma conta, e só uma participação viva por conta é aceita.
    /// </summary>
    private static async Task<ShoppingGroup> MoveToOwnGroupAsync(ShoppingDbContext db, ShoppingScope scope, ShoppingMember member, CancellationToken ct)
    {
        member.DeletedAt = scope.Now;
        scope.Change(ChangeTypes.Member, member.UserId, member.ToResponse());
        db.MemberAudit.Add(new ShoppingMemberAuditEntry
        {
            Id = Guid.CreateVersion7(),
            Event = ShoppingAuditEvents.MemberRemoved,
            ActorUserId = scope.ActorId,
            TargetUserId = member.UserId,
            OccurredAt = scope.Now,
        });
        await db.SaveChangesAsync(ct);

        var own = new ShoppingGroup { Id = Guid.CreateVersion7(), OwnerUserId = member.UserId, CreatedAt = scope.Now };
        db.Groups.Add(own);
        db.Members.Add(new ShoppingMember { GroupId = own.Id, UserId = member.UserId, IsOwner = true, CreatedAt = scope.Now });
        return own;
    }

    /// <summary>
    /// Só quem criou o grupo inclui ou remove pessoas. Quem entra precisa ter a permissão do módulo. Quem já abriu o
    /// módulo tem um grupo próprio: se esse grupo está vazio (só a pessoa, nada pedido na lista nem compra), ela o deixa e
    /// entra neste; se tem conteúdo ou outras pessoas, a inclusão é recusada, para ninguém perder a lista sem saber.
    /// </summary>
    private static async Task<IResult> PutMemberAsync(
        Guid userId,
        MemberRequest? request,
        HttpContext http,
        ICurrentUser current,
        ShoppingWriter writer,
        ShoppingDbContext db,
        IAccessGrants grants,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        // Antes de ler qualquer coisa da conta pedida: a recusa é a mesma, exista a conta ou não.
        if (!request.Deleted && AccountRoles.Of(http.User) != AccountRoles.Owner)
        {
            return ShoppingProblems.AdministratorOnly();
        }

        // O grupo atual de quem entra é lido (sem trava) só para ser travado junto com o de quem inclui, na ordem global:
        // o aceite de convite trava os dois na mesma ordem, então os dois caminhos juntos não se esperam.
        var guestGroup = request.Deleted
            ? null
            : await db.Members.AsNoTracking()
                .Where(x => x.UserId == userId && x.DeletedAt == null)
                .Select(x => (Guid?)x.GroupId)
                .SingleOrDefaultAsync(cancellationToken);

        // Without a name, the people are the ones of the person's own list: only who created a list changes them.
        var madeFor = request.GroupId ?? await db.Members.AsNoTracking()
            .Where(x => x.UserId == actor && x.DeletedAt == null)
            .Select(x => (Guid?)x.GroupId)
            .SingleOrDefaultAsync(cancellationToken);

        return await writer.RunAsync(actor, request.OperationId, madeFor, ApplyAsync, ReplayAsync, cancellationToken, guestGroup, aboutPeople: true);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            if (!scope.IsOwner)
            {
                return Reject(ShoppingProblems.OwnerOnly());
            }

            var member = await db.Members.SingleOrDefaultAsync(x => x.GroupId == scope.GroupId && x.UserId == userId, ct);
            if (request.Deleted)
            {
                if (member is null)
                {
                    return Reject(ShoppingProblems.NotFound());
                }

                if (member.IsOwner)
                {
                    return Reject(ShoppingProblems.Invalid("userId", "Quem criou o grupo não pode ser removido dele."));
                }

                if (member.DeletedAt is null)
                {
                    await MoveToOwnGroupAsync(db, scope, member, ct);
                }

                return WriteStep.Done(TypedResults.Ok(member.ToResponse()));
            }

            if (member is { DeletedAt: null })
            {
                return WriteStep.Done(TypedResults.Ok(member.ToResponse()));
            }

            if (!await grants.HasOwnAsync(userId, AccessPermissions.ShoppingModule, ct))
            {
                return Reject(ShoppingProblems.Invalid("userId", "A conta não existe ou não tem a permissão do módulo Compras."));
            }

            var elsewhere = await db.Members.SingleOrDefaultAsync(x => x.UserId == userId && x.DeletedAt == null, ct);
            if (elsewhere is not null && elsewhere.GroupId != scope.GroupId && elsewhere.GroupId != guestGroup)
            {
                // A pessoa mudou de grupo entre a leitura e a trava: o grupo novo não está travado na ordem. Recusa; tentar de novo vale.
                return Reject(ShoppingProblems.GroupChanged());
            }

            if (elsewhere is not null)
            {
                if (!await LeaveEmptyGroupAsync(db, elsewhere, scope.Now, ct))
                {
                    return Reject(ShoppingProblems.MemberElsewhere());
                }
            }

            if (member is null)
            {
                member = new ShoppingMember { GroupId = scope.GroupId, UserId = userId, CreatedAt = scope.Now };
                db.Members.Add(member);
            }
            else
            {
                member.DeletedAt = null;
            }

            scope.Change(ChangeTypes.Member, userId, member.ToResponse());
            db.MemberAudit.Add(new ShoppingMemberAuditEntry
            {
                Id = Guid.CreateVersion7(),
                Event = ShoppingAuditEvents.MemberAdded,
                ActorUserId = scope.ActorId,
                TargetUserId = userId,
                OccurredAt = scope.Now,
            });
            return WriteStep.Done(TypedResults.Ok(member.ToResponse()));
        }

        async Task<IResult> ReplayAsync(Guid groupId, CancellationToken ct) =>
            await db.Members.AsNoTracking().SingleOrDefaultAsync(x => x.GroupId == groupId && x.UserId == userId, ct) is { } member
                ? TypedResults.Ok(member.ToResponse())
                : ShoppingProblems.NotFound();
    }

    /// <summary>
    /// Tira a pessoa do grupo próprio dela, se ele estiver vazio. O grupo é travado antes de ser conferido, para um
    /// item pedido no mesmo instante não ficar para trás. Vazio é: nenhum produto vivo pedido na lista e nenhuma compra
    /// (a compra guarda o histórico). Devolve falso se o grupo tem um dos dois ou outras pessoas.
    /// </summary>
    internal static async Task<bool> LeaveEmptyGroupAsync(ShoppingDbContext db, ShoppingMember membership, DateTimeOffset now, CancellationToken ct)
    {
        var groupId = membership.GroupId;
        await db.Database.ExecuteSqlAsync($"""SELECT 1 FROM "shopping"."groups" WHERE id = {groupId} FOR UPDATE""", ct);

        var empty = membership.IsOwner
            && !await db.Members.AnyAsync(x => x.GroupId == groupId && x.UserId != membership.UserId && x.DeletedAt == null, ct)
            && !await db.ListItems.AnyAsync(
                x => x.GroupId == groupId && x.Needed && x.DeletedAt == null
                    && db.Products.Any(p => p.Id == x.ProductId && p.DeletedAt == null),
                ct)
            && !await db.Purchases.AnyAsync(x => x.GroupId == groupId, ct);
        if (!empty)
        {
            return false;
        }

        // Gravado já (dentro da transação): a participação nova não pode ser incluída antes de a antiga virar lápide.
        membership.DeletedAt = now;
        await db.SaveChangesAsync(ct);

        // O grupo fica sem ninguém: os convites dele que ainda esperavam deixam de valer, para ninguém entrar num grupo
        // abandonado. Na mesma transação: se a entrada no grupo novo for desfeita, os convites voltam a valer.
        await db.GroupInvites
            .Where(x => x.GroupId == groupId && x.UsedAt == null && x.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(x => x.RevokedAt, now), ct);
        return true;
    }
}
