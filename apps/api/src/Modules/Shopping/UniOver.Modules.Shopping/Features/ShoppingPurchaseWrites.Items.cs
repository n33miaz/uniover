using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;
using static UniOver.Modules.Shopping.Features.ShoppingWrites;

namespace UniOver.Modules.Shopping.Features;

/// <summary>A escrita das linhas da compra.</summary>
internal static partial class ShoppingPurchaseWrites
{
    /// <summary>"Peguei": inclui ou altera uma linha da compra aberta (quantidade, preço opcional, pego ou não).</summary>
    internal static async Task<IResult> PutPurchaseItemAsync(
        Guid purchaseId,
        Guid id,
        PurchaseItemRequest? request,
        ICurrentUser current,
        ShoppingWriter writer,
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

        if (!request.Deleted)
        {
            if (!ShoppingRules.IsQuantity(request.Quantity))
            {
                return ShoppingProblems.Invalid("quantity", "A quantidade deve ser maior que zero.");
            }

            if (!ShoppingRules.IsMoney(request.UnitPrice))
            {
                return ShoppingProblems.Invalid("unitPrice", "O preço não é um valor válido.");
            }

            if (!ShoppingRules.IsMoney(request.RegularPrice))
            {
                return ShoppingProblems.Invalid("regularPrice", "O preço normal não é um valor válido.");
            }

            // A promoção só faz sentido junto do preço pago e acima dele. Vale só quando o pedido grava o preço: o toque
            // em "peguei" e a quantidade levam a linha como estava e não são recusados por ela.
            if (request.Only is not (ChangedFields.Picked or ChangedFields.Quantity) && request.RegularPrice is { } regular)
            {
                if (request.UnitPrice is not { } paid)
                {
                    return ShoppingProblems.Invalid("regularPrice", "O preço normal precisa do preço pago.");
                }

                if (regular <= paid)
                {
                    return ShoppingProblems.Invalid("regularPrice", "O preço normal deve ser maior que o preço pago.");
                }
            }

            if (!ShoppingRules.Fits(ShoppingRules.Clean(request.PromoNote), ShoppingLimits.PromoNote))
            {
                return ShoppingProblems.Invalid("promoNote", $"A promoção aceita no máximo {ShoppingLimits.PromoNote} caracteres.");
            }
        }

        var promo = new ShoppingRules.Promo(request.RegularPrice, ShoppingRules.Clean(request.PromoNote));

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, ReplayAsync, cancellationToken);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            // A compra é procurada dentro do grupo; a linha, dentro da compra. É o que impede alcançar a linha de outro grupo.
            var purchase = await db.Purchases.SingleOrDefaultAsync(x => x.Id == purchaseId && x.GroupId == scope.GroupId && x.DeletedAt == null, ct);
            if (purchase is null)
            {
                return Reject(ShoppingProblems.NotFound());
            }

            if (purchase.Status != ShoppingPurchase.Open)
            {
                return Reject(ShoppingProblems.PurchaseClosed());
            }

            var sent = id;
            id = await CanonicalAsync(db, scope.GroupId, ChangeTypes.PurchaseItem, id, ct);
            if (request.Deleted && id != sent)
            {
                // Apagar pelo id juntado é apagar a cópia que o aparelho criou, não a linha que o grupo já tinha.
                return WriteStep.Done(TypedResults.NoContent());
            }

            var item = await db.PurchaseItems.SingleOrDefaultAsync(x => x.Id == id && x.PurchaseId == purchaseId, ct);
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
                    scope.Change(ChangeTypes.PurchaseItem, id, item.ToResponse());
                }

                return WriteStep.Done(TypedResults.Ok(item.ToResponse()));
            }

            var productId = await CanonicalAsync(db, scope.GroupId, ChangeTypes.Product, request.ProductId, ct);
            if (!await db.Products.AnyAsync(x => x.Id == productId && x.GroupId == scope.GroupId && x.DeletedAt == null, ct))
            {
                return Reject(ShoppingProblems.Invalid("productId", "Produto não encontrado neste grupo."));
            }

            // O relógio do aparelho só decide entre dois preços, descontada a diferença para o do servidor, e nunca vale à
            // frente dele.
            var at = ShoppingRules.ChangedAt(request.At, request.SentAt, scope.Now);
            var picks = request.Only is not (ChangedFields.Price or ChangedFields.Quantity);
            var prices = request.Only is not (ChangedFields.Picked or ChangedFields.Quantity);

            var twin = await db.PurchaseItems.SingleOrDefaultAsync(
                x => x.PurchaseId == purchaseId && x.ProductId == productId && x.DeletedAt == null && x.Id != id, ct);
            if (twin is not null)
            {
                if (item is not null)
                {
                    return Reject(ShoppingProblems.Duplicate("Este produto já está nesta compra."));
                }

                // Só se junta um id que ninguém usa: o de um registro de outro grupo é recusado como sempre foi, sem dizer de quem é.
                if (await db.PurchaseItems.AnyAsync(x => x.Id == id, ct))
                {
                    return Reject(ShoppingProblems.IdInUse());
                }

                // Dois aparelhos criaram a linha do mesmo produto: fica uma só. "Peguei" vence, vale a maior quantidade e,
                // se a linha que chega traz preço, o preço informado por último.
                twin.Picked |= picks && request.Picked;
                twin.Quantity = Math.Max(twin.Quantity, request.Quantity);
                if (prices && request.UnitPrice is not null)
                {
                    ShoppingRules.Price(twin, request.UnitPrice, at, promo);
                }

                twin.UpdatedAt = scope.Now;
                Merge(db, scope, ChangeTypes.PurchaseItem, id, twin.Id);
                scope.Change(ChangeTypes.PurchaseItem, twin.Id, twin.ToResponse());
                return WriteStep.Done(TypedResults.Ok(twin.ToResponse()));
            }

            // Só muda o que a pessoa mudou: o toque não leva junto o preço que o aparelho tinha. Na linha que nasce (ou
            // renasce) aqui, o campo que ela não mexeu entra neutro ("não peguei", sem preço): é o mesmo que a junção
            // faria com ele, então o resultado não depende de qual aparelho chegou primeiro.
            var fresh = item is null || item.DeletedAt is not null;
            if (item is null)
            {
                item = new PurchaseItem { Id = id, PurchaseId = purchaseId, CreatedAt = scope.Now };
                db.PurchaseItems.Add(item);
            }

            item.ProductId = productId;
            if (fresh || request.Only is null or ChangedFields.Quantity)
            {
                item.Quantity = request.Quantity;
            }

            if (fresh)
            {
                item.Picked = false;
                item.UnitPrice = null;
                item.RegularPrice = null;
                item.PromoNote = null;
                item.PricedAt = null;
            }

            if (picks)
            {
                item.Picked = request.Picked;
            }

            if (prices)
            {
                ShoppingRules.Price(item, request.UnitPrice, at, promo);
            }

            item.DeletedAt = null;
            item.UpdatedAt = scope.Now;
            scope.Change(ChangeTypes.PurchaseItem, id, item.ToResponse());
            return WriteStep.Done(TypedResults.Ok(item.ToResponse()));
        }

        async Task<IResult> ReplayAsync(Guid groupId, CancellationToken ct)
        {
            var canonical = await CanonicalAsync(db, groupId, ChangeTypes.PurchaseItem, id, ct);
            if (request.Deleted && canonical != id)
            {
                return TypedResults.NoContent();
            }

            var item = await (
                from line in db.PurchaseItems.AsNoTracking()
                join purchase in db.Purchases.AsNoTracking() on line.PurchaseId equals purchase.Id
                where line.Id == canonical && line.PurchaseId == purchaseId && purchase.GroupId == groupId
                select line).SingleOrDefaultAsync(ct);
            return item is null ? ShoppingProblems.NotFound() : TypedResults.Ok(item.ToResponse());
        }
    }
}
