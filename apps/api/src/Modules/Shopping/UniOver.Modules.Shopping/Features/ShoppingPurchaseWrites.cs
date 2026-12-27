using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;
using static UniOver.Modules.Shopping.Features.ShoppingWrites;

namespace UniOver.Modules.Shopping.Features;

/// <summary>As escritas da compra: abrir, mudar o teto, fechar e as linhas dela.</summary>
internal static partial class ShoppingPurchaseWrites
{
    /// <summary>
    /// Abre a ida ao mercado. A partir da lista (o padrão), cada item marcado como "precisa" vira uma linha da compra; do
    /// zero, a compra nasce vazia e só tem o que a pessoa puser nela.
    /// </summary>
    internal static async Task<IResult> OpenPurchaseAsync(
        Guid id, OpenPurchaseRequest? request, ICurrentUser current, ShoppingWriter writer, ShoppingDbContext db, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        if (!ShoppingRules.IsMoney(request.Budget))
        {
            return ShoppingProblems.Invalid("budget", "O teto não é um valor válido.");
        }

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, (groupId, ct) => ReplayPurchaseAsync(db, id, groupId, ct), cancellationToken);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            var existing = await db.Purchases.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id && x.GroupId == scope.GroupId, ct);
            if (existing is not null)
            {
                // Outra operação já abriu esta compra: nada a refazer, vale o que está lá.
                return WriteStep.Done(TypedResults.Ok(existing.ToResponse()));
            }

            // Uma compra aberta por grupo: o grupo está travado, então duas aberturas ao mesmo tempo não passam juntas.
            var open = await db.Purchases.AsNoTracking()
                .Where(x => x.GroupId == scope.GroupId && x.Status == ShoppingPurchase.Open && x.DeletedAt == null)
                .OrderBy(x => x.StartedAt)
                .FirstOrDefaultAsync(ct);
            if (open is not null)
            {
                return Reject(ShoppingProblems.PurchaseAlreadyOpen(open.Id));
            }

            var purchase = new ShoppingPurchase
            {
                Id = id,
                GroupId = scope.GroupId,
                Status = ShoppingPurchase.Open,
                Budget = request.Budget,
                FromList = request.FromList ?? true,
                StartedAt = scope.Now,
                UpdatedAt = scope.Now,
            };
            db.Purchases.Add(purchase);
            scope.Change(ChangeTypes.Purchase, id, purchase.ToResponse());
            if (!purchase.FromList)
            {
                return WriteStep.Done(TypedResults.Ok(purchase.ToResponse()));
            }

            var needed = await db.ListItems.AsNoTracking()
                .Where(x => x.GroupId == scope.GroupId && x.Needed && x.DeletedAt == null
                    && db.Products.Any(p => p.Id == x.ProductId && p.DeletedAt == null))
                .OrderBy(x => x.CreatedAt)
                .ToListAsync(ct);
            foreach (var listItem in needed)
            {
                var line = new PurchaseItem
                {
                    Id = Guid.CreateVersion7(),
                    PurchaseId = id,
                    ProductId = listItem.ProductId,
                    Quantity = listItem.Quantity,
                    CreatedAt = scope.Now,
                    UpdatedAt = scope.Now,
                };
                db.PurchaseItems.Add(line);
                scope.Change(ChangeTypes.PurchaseItem, line.Id, line.ToResponse());
            }

            return WriteStep.Done(TypedResults.Ok(purchase.ToResponse()));
        }
    }

    internal static async Task<IResult> PutBudgetAsync(
        Guid id, BudgetRequest? request, ICurrentUser current, ShoppingWriter writer, ShoppingDbContext db, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        if (!ShoppingRules.IsMoney(request.Budget))
        {
            return ShoppingProblems.Invalid("budget", "O teto não é um valor válido.");
        }

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, (groupId, ct) => ReplayPurchaseAsync(db, id, groupId, ct), cancellationToken);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            var purchase = await db.Purchases.SingleOrDefaultAsync(x => x.Id == id && x.GroupId == scope.GroupId && x.DeletedAt == null, ct);
            if (purchase is null)
            {
                return Reject(ShoppingProblems.NotFound());
            }

            if (purchase.Status != ShoppingPurchase.Open)
            {
                return Reject(ShoppingProblems.PurchaseClosed());
            }

            purchase.Budget = request.Budget;
            purchase.UpdatedAt = scope.Now;
            scope.Change(ChangeTypes.Purchase, id, purchase.ToResponse());
            return WriteStep.Done(TypedResults.Ok(purchase.ToResponse()));
        }
    }

    /// <summary>Fecha a compra com o total pago e a loja. Fechar de novo não muda nada: vale o primeiro fechamento.</summary>
    internal static async Task<IResult> ClosePurchaseAsync(
        Guid id, ClosePurchaseRequest? request, ICurrentUser current, ShoppingWriter writer, ShoppingDbContext db, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        var store = ShoppingRules.Clean(request.Store);
        var receiptKey = ShoppingRules.Clean(request.ReceiptKey);
        if (!ShoppingRules.IsMoney(request.TotalPaid))
        {
            return ShoppingProblems.Invalid("totalPaid", "O total pago não é um valor válido.");
        }

        if (!ShoppingRules.Fits(store, ShoppingLimits.Store))
        {
            return ShoppingProblems.Invalid("store", $"A loja aceita no máximo {ShoppingLimits.Store} caracteres.");
        }

        if (!ShoppingRules.Fits(receiptKey, ShoppingLimits.ReceiptKey))
        {
            return ShoppingProblems.Invalid("receiptKey", $"A chave da nota aceita no máximo {ShoppingLimits.ReceiptKey} caracteres.");
        }

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, (groupId, ct) => ReplayPurchaseAsync(db, id, groupId, ct), cancellationToken);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            var purchase = await db.Purchases.SingleOrDefaultAsync(x => x.Id == id && x.GroupId == scope.GroupId && x.DeletedAt == null, ct);
            if (purchase is null)
            {
                return Reject(ShoppingProblems.NotFound());
            }

            if (purchase.Status == ShoppingPurchase.Open)
            {
                purchase.Status = ShoppingPurchase.Closed;
                purchase.TotalPaid = request.TotalPaid;
                purchase.Store = store;
                purchase.ReceiptKey = receiptKey;
                purchase.ClosedAt = scope.Now;
                purchase.UpdatedAt = scope.Now;
                scope.Change(ChangeTypes.Purchase, id, purchase.ToResponse());

                // A lista da casa continua existindo, mas o que foi pego deixa de estar pendente nela.
                var pickedProducts = await db.PurchaseItems
                    .Where(x => x.PurchaseId == id && x.Picked && x.DeletedAt == null)
                    .Select(x => x.ProductId)
                    .Distinct()
                    .ToListAsync(ct);
                if (pickedProducts.Count != 0)
                {
                    var listItems = await db.ListItems
                        .Where(x => x.GroupId == scope.GroupId && x.Needed && x.DeletedAt == null && pickedProducts.Contains(x.ProductId))
                        .ToListAsync(ct);
                    foreach (var listItem in listItems)
                    {
                        listItem.Needed = false;
                        listItem.UpdatedAt = scope.Now;
                        scope.Change(ChangeTypes.ListItem, listItem.Id, listItem.ToResponse());
                    }
                }
            }

            return WriteStep.Done(TypedResults.Ok(purchase.ToResponse()));
        }
    }

    private static async Task<IResult> ReplayPurchaseAsync(ShoppingDbContext db, Guid id, Guid groupId, CancellationToken ct) =>
        await db.Purchases.AsNoTracking().SingleOrDefaultAsync(x => x.Id == id && x.GroupId == groupId, ct) is { } purchase
            ? TypedResults.Ok(purchase.ToResponse())
            : ShoppingProblems.NotFound();
}
