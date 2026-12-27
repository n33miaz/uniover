using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.Modules.Shopping.Features;

internal static partial class ShoppingWrites
{
    private static readonly JsonSerializerOptions OperationJson = new(JsonSerializerDefaults.Web);

    public const int MaxOperations = 50;

    /// <summary>
    /// Aplica até cinquenta escritas guardadas no aparelho, na ordem recebida. Cada uma passa pela mesma rotina da sua
    /// rota (mesmo grupo de quem chama, mesma validação, mesma idempotência) e tem a própria transação: uma recusa não
    /// desfaz as anteriores nem impede as seguintes. A resposta traz o desfecho de cada operação.
    /// </summary>
    private static async Task<IResult> OperationsAsync(
        ShoppingOperationsRequest? request,
        HttpContext http,
        ICurrentUser current,
        ShoppingWriter writer,
        ShoppingDbContext db,
        IAccessGrants grants,
        CancellationToken cancellationToken)
    {
        if (current.UserId is null)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request?.Operations is not { Count: > 0 and <= MaxOperations } operations || operations.Any(x => x is null))
        {
            return ShoppingProblems.Invalid("operations", $"Envie entre 1 e {MaxOperations} operações.");
        }

        if (operations.Any(x => x.OperationId == Guid.Empty))
        {
            return ShoppingProblems.Invalid("operationId", "Cada operação precisa de um UUID.");
        }

        var results = new List<ShoppingOperationResult>(operations.Count);
        foreach (var operation in operations)
        {
            IResult result;
            try
            {
                result = await DispatchAsync(operation, request.SentAt, http, current, writer, db, grants, cancellationToken);
            }
            catch (JsonException)
            {
                result = ShoppingProblems.Invalid("body", "O corpo da operação não é válido.");
            }

            results.Add(ToResult(operation.OperationId, result));

            // Cada operação começa sem nada rastreado da anterior.
            db.ChangeTracker.Clear();
        }

        return TypedResults.Ok((IReadOnlyList<ShoppingOperationResult>)results);
    }

    /// <summary>O desfecho de uma operação do lote. Um resultado sem status conhecido conta como falha, nunca como aplicado.</summary>
    private static ShoppingOperationResult ToResult(Guid operationId, IResult result)
    {
        var status = (result as IStatusCodeHttpResult)?.StatusCode ?? StatusCodes.Status500InternalServerError;
        if (result is not ProblemHttpResult problem)
        {
            Guid? entityId = (result as IValueHttpResult)?.Value switch
            {
                ProductResponse product => product.Id,
                ListItemResponse item => item.Id,
                PurchaseItemResponse line => line.Id,
                _ => null,
            };
            return new ShoppingOperationResult(operationId, status, null, null, entityId);
        }

        var open = problem.ProblemDetails.Extensions.TryGetValue(ShoppingProblems.OpenPurchaseIdExtension, out var value) ? value as Guid? : null;
        return new ShoppingOperationResult(operationId, status, problem.ProblemDetails.Type, open);
    }

    private static Task<IResult> DispatchAsync(
        ShoppingOperationRequest operation,
        DateTimeOffset? sentAt,
        HttpContext http,
        ICurrentUser current,
        ShoppingWriter writer,
        ShoppingDbContext db,
        IAccessGrants grants,
        CancellationToken ct) => operation.Kind switch
    {
        OperationKinds.Member => PutMemberAsync(operation.Id, Read<MemberRequest>(operation, sentAt), http, current, writer, db, grants, ct),
        OperationKinds.Product => PutProductAsync(operation.Id, Read<ProductRequest>(operation, sentAt), current, writer, db, ct),
        OperationKinds.ListItem => PutListItemAsync(operation.Id, Read<ListItemRequest>(operation, sentAt), current, writer, db, ct),
        OperationKinds.OpenPurchase => ShoppingPurchaseWrites.OpenPurchaseAsync(operation.Id, Read<OpenPurchaseRequest>(operation, sentAt), current, writer, db, ct),
        OperationKinds.Budget => ShoppingPurchaseWrites.PutBudgetAsync(operation.Id, Read<BudgetRequest>(operation, sentAt), current, writer, db, ct),
        OperationKinds.ClosePurchase => ShoppingPurchaseWrites.ClosePurchaseAsync(operation.Id, Read<ClosePurchaseRequest>(operation, sentAt), current, writer, db, ct),
        OperationKinds.PurchaseItem when operation.PurchaseId is { } purchaseId =>
            ShoppingPurchaseWrites.PutPurchaseItemAsync(purchaseId, operation.Id, Read<PurchaseItemRequest>(operation, sentAt), current, writer, db, ct),
        _ => Task.FromResult(ShoppingProblems.Invalid("kind", "A operação não é reconhecida.")),
    };

    /// <summary>
    /// O corpo da operação na forma do pedido da rota. O UUID que vale é sempre o do envelope, nunca um vindo no corpo; a
    /// hora do envio do lote vale para cada operação dele.
    /// </summary>
    private static T? Read<T>(ShoppingOperationRequest operation, DateTimeOffset? sentAt)
        where T : class
    {
        if (operation.Body is not { ValueKind: JsonValueKind.Object } body)
        {
            return null;
        }

        var node = new JsonObject();
        foreach (var property in body.EnumerateObject())
        {
            if (!string.Equals(property.Name, "operationId", StringComparison.OrdinalIgnoreCase))
            {
                node[property.Name] = JsonNode.Parse(property.Value.GetRawText());
            }
        }

        node["operationId"] = operation.OperationId;
        if (operation.GroupId is { } group)
        {
            node["groupId"] = group;
        }

        if (operation.At is { } at && !node.ContainsKey("at"))
        {
            node["at"] = at;
        }

        if (sentAt is { } sent && !node.ContainsKey("sentAt"))
        {
            node["sentAt"] = sent;
        }

        return node.Deserialize<T>(OperationJson);
    }
}
