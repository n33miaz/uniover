using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Shopping.Infrastructure;

namespace UniOver.Modules.Shopping.Features;

internal static class EconomizeIntegrationEndpoints
{
    public const string ImportPath = "/import/economize";

    /// <summary>Só o administrador com o módulo: a chave do Economize é a dele, e o que ela traz é dele.</summary>
    public static void MapEconomizeIntegration(this IEndpointRouteBuilder group)
    {
        group.MapGet("/advice", (EconomizeAdviceCache cache) => TypedResults.Ok(cache.Get()))
            .RequireAuthorization(ShoppingAuth.Module, UniOverAuth.OwnerPolicy)
            .Produces<EconomizeAdviceResponse>();
        group.MapPost(ImportPath, StartAsync)
            .RequireAuthorization(ShoppingAuth.Module, UniOverAuth.OwnerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<EconomizeImportStatusResponse>(StatusCodes.Status202Accepted);
        group.MapGet(ImportPath, StateAsync)
            .RequireAuthorization(ShoppingAuth.Module, UniOverAuth.OwnerPolicy)
            .Produces<EconomizeImportStatusResponse>();
        group.MapPost(ImportPath + "/file", ImportFileAsync)
            .RequireAuthorization(ShoppingAuth.Module, UniOverAuth.OwnerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<EconomizeImportStatusResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status413PayloadTooLarge);
    }

    /// <summary>O arquivo exportado do Economize: até 2 MB e 500 compras, no formato da página de compras de lá.</summary>
    public const int MaxFileBytes = 2 * 1024 * 1024;

    public const int MaxFileTrips = 500;

    /// <summary>
    /// Importa um arquivo exportado do Economize (o mesmo formato da página de compras de lá) no grupo de quem chama, pela
    /// mesma rotina da busca, e responde no fim. Não fala com o Economize: serve com a integração desligada.
    /// </summary>
    private static async Task<IResult> ImportFileAsync(
        HttpRequest request,
        ICurrentUser current,
        ShoppingGroupService groups,
        EconomizeImportRunner runner,
        TimeProvider time,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (request.ContentLength > MaxFileBytes)
        {
            return TooLarge();
        }

        // Lido com teto, mesmo sem Content-Length: um corpo maior que o limite não chega inteiro à memória.
        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await request.Body.ReadAsync(chunk, cancellationToken)) > 0)
        {
            if (buffer.Length + read > MaxFileBytes)
            {
                return TooLarge();
            }

            buffer.Write(chunk, 0, read);
        }

        EconomizeTripsPage? page;
        try
        {
            using var document = JsonDocument.Parse(buffer.ToArray());
            page = EconomizeMapping.ParseTrips(document.RootElement);
        }
        catch (JsonException)
        {
            page = null;
        }

        if (page is null)
        {
            return ShoppingProblems.Invalid("trips", "O arquivo não está no formato exportado pelo Economize.");
        }

        if (page.Trips.Count > MaxFileTrips)
        {
            return ShoppingProblems.Invalid("trips", $"O arquivo aceita no máximo {MaxFileTrips} compras.");
        }

        var now = time.GetUtcNow();
        if (page.Trips.Any(x => !EconomizeTripLimits.IsSane(x, now)))
        {
            return ShoppingProblems.Invalid("trips", "O arquivo tem compra com data, valor, quantidade ou texto fora do aceito.");
        }

        // The history of purchases goes only into a group the person is in: what was received is for the use of the list.
        if (await ImportGroupAsync(groups, userId, cancellationToken) is not { } groupId)
        {
            return ShoppingProblems.MembershipChanged();
        }

        var counts = await runner.SaveAsync(groupId, userId, page.Trips, cancellationToken);
        return counts is { } done
            ? TypedResults.Ok(new EconomizeImportStatusResponse(false, true, done.Imported, done.Existing, done.Ignored, null))
            : ShoppingProblems.MembershipChanged();

        static IResult TooLarge() =>
            Results.Problem(statusCode: StatusCodes.Status413PayloadTooLarge, title: "O arquivo passa de 2 MB.");
    }

    /// <summary>
    /// Where the purchases of a person go: the open list when the person is in its group, else their own. What was received is for
    /// the use of the list, so it never takes the history of who received it.
    /// </summary>
    private static async Task<Guid?> ImportGroupAsync(ShoppingGroupService groups, Guid userId, CancellationToken cancellationToken) =>
        await groups.GetForUserAsync(userId, cancellationToken) is { IsReceived: false } open
            ? open.GroupId
            : (await groups.OwnAsync(userId, cancellationToken))?.GroupId;

    /// <summary>Começa (ou devolve a que já corre) a importação no grupo de quem chama; o grupo nunca vem do cliente.</summary>
    private static async Task<IResult> StartAsync(
        ICurrentUser current,
        ShoppingGroupService groups,
        EconomizeImportQueue queue,
        IOptions<ShoppingModuleOptions> options,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ShoppingProblems.Unauthenticated();
        }

        if (!options.Value.Economize.IsActive)
        {
            return TypedResults.Accepted(
                $"/api/v1/{ShoppingModule.Name}{ImportPath}",
                new EconomizeImportStatusResponse(false, true, 0, 0, 0, EconomizeReasons.Disabled));
        }

        if (await ImportGroupAsync(groups, userId, cancellationToken) is not { } groupId)
        {
            return ShoppingProblems.MembershipChanged();
        }

        return TypedResults.Accepted($"/api/v1/{ShoppingModule.Name}{ImportPath}", queue.Start(groupId, userId));
    }

    private static async Task<IResult> StateAsync(ICurrentUser current, ShoppingGroupService groups, EconomizeImportQueue queue, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ShoppingProblems.Unauthenticated();
        }

        return await ImportGroupAsync(groups, userId, cancellationToken) is { } groupId
            ? TypedResults.Ok(queue.Get(groupId))
            : ShoppingProblems.NotFound();
    }
}
