using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.Modules.Shopping.Features;

/// <summary>
/// As escritas: cada uma é uma operação pequena, com o id do registro gerado no aparelho. Todas passam por
/// <see cref="ShoppingWriter"/>, que dá o grupo de quem chama; cada consulta filtra por ele, então o id de um registro de
/// outro grupo nunca é lido nem alterado (responde 404 ou 409 sem revelar nada).
/// </summary>
internal static partial class ShoppingWrites
{
    public static void MapShoppingWrites(this IEndpointRouteBuilder group)
    {
        group.MapPut("/group/members/{userId:guid}", PutMemberAsync).Write<MemberResponse>();
        group.MapPost("/group/leave", LeaveGroupAsync).Write<GroupResponse>();
        group.MapPut("/group/open", OpenListAsync).Write<GroupResponse>();
        // Produto, item e linha respondem 204 ao apagar pelo id de uma cópia juntada: nada muda.
        group.MapPut("/products/{id:guid}", PutProductAsync).Write<ProductResponse>().Produces(StatusCodes.Status204NoContent);
        group.MapPut("/list-items/{id:guid}", PutListItemAsync).Write<ListItemResponse>().Produces(StatusCodes.Status204NoContent);
        group.MapPost("/purchases/{id:guid}/open", ShoppingPurchaseWrites.OpenPurchaseAsync).Write<PurchaseResponse>();
        group.MapPut("/purchases/{id:guid}/budget", ShoppingPurchaseWrites.PutBudgetAsync).Write<PurchaseResponse>();
        group.MapPost("/purchases/{id:guid}/close", ShoppingPurchaseWrites.ClosePurchaseAsync).Write<PurchaseResponse>();
        group.MapPut("/purchases/{purchaseId:guid}/items/{id:guid}", ShoppingPurchaseWrites.PutPurchaseItemAsync)
            .Write<PurchaseItemResponse>()
            .Produces(StatusCodes.Status204NoContent);
        group.MapPost("/operations", OperationsAsync)
            .RequireAuthorization(ShoppingAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<IReadOnlyList<ShoppingOperationResult>>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static RouteHandlerBuilder Write<TResponse>(this RouteHandlerBuilder builder) =>
        builder
            // Tag fixa do contrato OpenAPI, qualquer que seja a classe do handler.
            .WithTags("ShoppingWrites")
            .RequireAuthorization(ShoppingAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<TResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireIdempotency<ShoppingDbContext>();

    internal static IResult MissingBody() => ShoppingProblems.Invalid("body", "O corpo é obrigatório.");

    internal static WriteStep Reject(IResult result) => WriteStep.Rejected(result);

    /// <summary>Chooses which list is open: the one a holder gives, or one's own. The answer to a list that is not reached never says if it exists.</summary>
    private static async Task<IResult> OpenListAsync(
        OpenListRequest? request, ICurrentUser current, ShoppingGroupService groups, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        return await groups.OpenAsync(actor, request.HolderId, cancellationToken) is { } open
            ? TypedResults.Ok(open.ToResponse())
            : ShoppingProblems.NotFound();
    }

    private static async Task<IResult> PutProductAsync(
        Guid id, ProductRequest? request, ICurrentUser current, ShoppingWriter writer, ShoppingDbContext db, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } actor)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request is null)
        {
            return MissingBody();
        }

        var name = ShoppingRules.Clean(request.Name);
        // Sem categoria escolhida, vale a da tabela de categorias pelo nome (a mesma regra do app).
        var section = ShoppingRules.Clean(request.Section) ?? (name is null ? string.Empty : ShoppingCategories.Categorize(name));
        var unit = ShoppingRules.Clean(request.Unit);
        var size = ShoppingRules.Clean(request.Size);
        if (!request.Deleted)
        {
            if (name is null)
            {
                return ShoppingProblems.Invalid("name", "O nome é obrigatório.");
            }

            if (!ShoppingRules.Fits(name, ShoppingLimits.Name))
            {
                return ShoppingProblems.Invalid("name", $"O nome aceita no máximo {ShoppingLimits.Name} caracteres.");
            }

            if (!ShoppingRules.Fits(section, ShoppingLimits.Section))
            {
                return ShoppingProblems.Invalid("section", $"A seção aceita no máximo {ShoppingLimits.Section} caracteres.");
            }

            if (!ShoppingRules.Fits(unit, ShoppingLimits.Unit))
            {
                return ShoppingProblems.Invalid("unit", $"A unidade aceita no máximo {ShoppingLimits.Unit} caracteres.");
            }

            if (!ShoppingRules.Fits(size, ShoppingLimits.Size))
            {
                return ShoppingProblems.Invalid("size", $"O tamanho aceita no máximo {ShoppingLimits.Size} caracteres.");
            }
        }

        return await writer.RunAsync(actor, request.OperationId, request.GroupId, ApplyAsync, ReplayAsync, cancellationToken);

        async Task<WriteStep> ApplyAsync(ShoppingScope scope, CancellationToken ct)
        {
            var sent = id;
            id = await CanonicalAsync(db, scope.GroupId, ChangeTypes.Product, id, ct);
            if (request.Deleted && id != sent)
            {
                // Apagar pelo id juntado é apagar a cópia que o aparelho criou, não o registro que o grupo já tinha.
                return WriteStep.Done(TypedResults.NoContent());
            }

            var product = await db.Products.SingleOrDefaultAsync(x => x.Id == id && x.GroupId == scope.GroupId, ct);
            if (request.Deleted)
            {
                if (product is null)
                {
                    return Reject(ShoppingProblems.NotFound());
                }

                // A lápide não mexe no conteúdo: só marca e avisa o feed.
                if (product.DeletedAt is null)
                {
                    product.DeletedAt = scope.Now;
                    product.UpdatedAt = scope.Now;
                    scope.Change(ChangeTypes.Product, id, product.ToResponse());
                }

                return WriteStep.Done(TypedResults.Ok(product.ToResponse()));
            }

            // Sem mudar o nome de um produto vivo, a chave fica como está: a gravada antes pode ter acento e ter um gêmeo sem ele.
            var renamed = product is not { DeletedAt: null } || product.Name != name;
            var normalized = renamed ? ProductNames.Normalize(name!) : product!.NormalizedName;
            var twin = !renamed ? null : await db.Products.SingleOrDefaultAsync(
                x => x.GroupId == scope.GroupId && x.NormalizedName == normalized && x.DeletedAt == null && x.Id != id, ct);
            if (twin is not null)
            {
                if (product is not null)
                {
                    // Um produto que já existe e passaria a ter o nome de outro: isso é escolha de quem renomeia, não repetição.
                    return Reject(ShoppingProblems.Duplicate("Já existe um produto com esse nome neste grupo."));
                }

                // Só se junta um id que ninguém usa: o de um registro de outro grupo é recusado como sempre foi, sem dizer de quem é.
                if (await db.Products.AnyAsync(x => x.Id == id, ct))
                {
                    return Reject(ShoppingProblems.IdInUse());
                }

                // Dois aparelhos criaram o mesmo produto: fica um só. Cada campo é escolhido sem depender de quem chegou primeiro.
                twin.Name = ShoppingRules.Prefer(twin.Name, name)!;
                twin.Section = ShoppingRules.Prefer(twin.Section, section) ?? string.Empty;
                twin.Unit = ShoppingRules.Prefer(twin.Unit, unit);
                twin.Size = ShoppingRules.Prefer(twin.Size, size);
                twin.UpdatedAt = scope.Now;
                Merge(db, scope, ChangeTypes.Product, id, twin.Id);
                scope.Change(ChangeTypes.Product, twin.Id, twin.ToResponse());
                return WriteStep.Done(TypedResults.Ok(twin.ToResponse()));
            }

            if (product is null)
            {
                product = new Product { Id = id, GroupId = scope.GroupId, CreatedAt = scope.Now };
                db.Products.Add(product);
            }

            product.Name = name!;
            product.NormalizedName = normalized;
            product.Section = section;
            product.Unit = unit;
            product.Size = size;
            product.DeletedAt = null;
            product.UpdatedAt = scope.Now;
            scope.Change(ChangeTypes.Product, id, product.ToResponse());
            return WriteStep.Done(TypedResults.Ok(product.ToResponse()));
        }

        async Task<IResult> ReplayAsync(Guid groupId, CancellationToken ct)
        {
            var canonical = await CanonicalAsync(db, groupId, ChangeTypes.Product, id, ct);
            if (request.Deleted && canonical != id)
            {
                return TypedResults.NoContent();
            }

            return await db.Products.AsNoTracking().SingleOrDefaultAsync(x => x.Id == canonical && x.GroupId == groupId, ct) is { } product
                ? TypedResults.Ok(product.ToResponse())
                : ShoppingProblems.NotFound();
        }
    }

    /// <summary>
    /// O id que vale para um registro: o próprio, ou aquele a que ele foi juntado. A consulta é sempre dentro do grupo de
    /// quem chama e da mesma espécie, então um id de outro grupo nunca é trocado por nada, nem o de um produto vira item.
    /// </summary>
    internal static async Task<Guid> CanonicalAsync(ShoppingDbContext db, Guid groupId, string entityType, Guid id, CancellationToken ct) =>
        await db.MergedIds.AsNoTracking()
            .Where(x => x.GroupId == groupId && x.EntityType == entityType && x.MergedId == id)
            .Select(x => (Guid?)x.CanonicalId)
            .SingleOrDefaultAsync(ct) ?? id;

    /// <summary>Anota que o id criado no aparelho passou a ser o registro que o grupo já tinha.</summary>
    internal static void Merge(ShoppingDbContext db, ShoppingScope scope, string entityType, Guid mergedId, Guid canonicalId) =>
        db.MergedIds.Add(new ShoppingMergedId
        {
            GroupId = scope.GroupId,
            EntityType = entityType,
            MergedId = mergedId,
            CanonicalId = canonicalId,
            CreatedAt = scope.Now,
        });
}
