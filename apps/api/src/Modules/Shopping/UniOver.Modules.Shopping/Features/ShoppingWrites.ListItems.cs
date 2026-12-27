using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.Modules.Shopping.Features;

internal static partial class ShoppingWrites
{
    private static async Task<IResult> PutListItemAsync(
        Guid id, ListItemRequest? request, ICurrentUser current, ShoppingWriter writer, ShoppingDbContext db, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        var note = ShoppingRules.Clean(request.Note);
        if (!request.Deleted)
        {
            if (!ShoppingRules.IsQuantity(request.Quantity))
            {
                return ShoppingProblems.Invalid("quantity", "A quantidade deve ser maior que zero.");
            }

            if (!ShoppingRules.Fits(note, ShoppingLimits.Note))
            {
                return ShoppingProblems.Invalid("note", $"A observação aceita no máximo {ShoppingLimits.Note} caracteres.");
            }
        }

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, ReplayAsync, cancellationToken);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            var sent = id;
            id = await CanonicalAsync(db, scope.GroupId, ChangeTypes.ListItem, id, ct);
            if (request.Deleted && id != sent)
            {
                // Apagar pelo id juntado é apagar a cópia que o aparelho criou, não o item que o grupo já tinha.
                return WriteStep.Done(TypedResults.NoContent());
            }

            var item = await db.ListItems.SingleOrDefaultAsync(x => x.Id == id && x.GroupId == scope.GroupId, ct);
            if (request.Deleted)
            {
                if (item is null)
                {
                    return Reject(ShoppingProblems.NotFound());
                }

                if (item.DeletedAt is null)
                {
                    item.DeletedAt = scope.Now;
                    item.UpdatedAt = scope.Now;
                    scope.Change(ChangeTypes.ListItem, id, item.ToResponse());
                }

                return WriteStep.Done(TypedResults.Ok(item.ToResponse()));
            }

            var productId = await CanonicalAsync(db, scope.GroupId, ChangeTypes.Product, request.ProductId, ct);
            if (!await db.Products.AnyAsync(x => x.Id == productId && x.GroupId == scope.GroupId && x.DeletedAt == null, ct))
            {
                return Reject(ShoppingProblems.Invalid("productId", "Produto não encontrado neste grupo."));
            }

            var twin = await db.ListItems.SingleOrDefaultAsync(
                x => x.GroupId == scope.GroupId && x.ProductId == productId && x.DeletedAt == null && x.Id != id, ct);
            if (twin is not null)
            {
                if (item is not null)
                {
                    return Reject(ShoppingProblems.Duplicate("Este produto já está na lista."));
                }

                // Só se junta um id que ninguém usa: o de um registro de outro grupo é recusado como sempre foi, sem dizer de quem é.
                if (await db.ListItems.AnyAsync(x => x.Id == id, ct))
                {
                    return Reject(ShoppingProblems.IdInUse());
                }

                // Dois aparelhos puseram o mesmo produto na lista: fica um item só. "Precisa" vence, vale a maior quantidade.
                twin.Needed |= request.Only != ChangedFields.Quantity && request.Needed;
                twin.Quantity = Math.Max(twin.Quantity, request.Quantity);
                twin.Note = ShoppingRules.Prefer(twin.Note, note);
                twin.UpdatedAt = scope.Now;
                Merge(db, scope, ChangeTypes.ListItem, id, twin.Id);
                scope.Change(ChangeTypes.ListItem, twin.Id, twin.ToResponse());
                return WriteStep.Done(TypedResults.Ok(twin.ToResponse()));
            }

            // Num item que já existe, o toque em "precisa" ou "já tenho" não regrava o resto com o que o aparelho tinha,
            // e a quantidade nova não traz de volta o que outra pessoa tirou da lista.
            var fresh = item is null || item.DeletedAt is not null;
            if (item is null)
            {
                item = new ShoppingListItem { Id = id, GroupId = scope.GroupId, CreatedAt = scope.Now };
                db.ListItems.Add(item);
            }

            item.ProductId = productId;
            if (fresh || request.Only != ChangedFields.Needed)
            {
                item.Quantity = request.Quantity;
            }

            if (fresh || request.Only is not (ChangedFields.Needed or ChangedFields.Quantity))
            {
                item.Note = note;
            }

            if (fresh || request.Only != ChangedFields.Quantity)
            {
                item.Needed = request.Needed;
            }

            item.DeletedAt = null;
            item.UpdatedAt = scope.Now;
            scope.Change(ChangeTypes.ListItem, id, item.ToResponse());
            return WriteStep.Done(TypedResults.Ok(item.ToResponse()));
        }

        async Task<IResult> ReplayAsync(Guid groupId, CancellationToken ct)
        {
            var canonical = await CanonicalAsync(db, groupId, ChangeTypes.ListItem, id, ct);
            if (request.Deleted && canonical != id)
            {
                return TypedResults.NoContent();
            }

            return await db.ListItems.AsNoTracking().SingleOrDefaultAsync(x => x.Id == canonical && x.GroupId == groupId, ct) is { } item
                ? TypedResults.Ok(item.ToResponse())
                : ShoppingProblems.NotFound();
        }
    }
}
