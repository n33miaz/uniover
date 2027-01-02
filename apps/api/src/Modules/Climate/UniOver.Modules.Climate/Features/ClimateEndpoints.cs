using System.Globalization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.AspNetCore.Routing;
using Microsoft.OpenApi;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Climate.Features;

internal static class ClimateEndpoints
{
    private const int MaxTokenLength = 1024;

    /// <summary>Toda rota exige <c>module:climate</c>; a conta de quem chama, com o que ela recebe da família, delimita o que ela alcança.</summary>
    public static void MapClimate(this IEndpointRouteBuilder group)
    {
        group.MapGet("/units", ReadAsync)
            .RequireAuthorization(ClimateAccess.Policy)
            .Produces<ClimateUnitsResponse>();
        group.MapPost("/units/off", TurnAllOffAsync)
            .RequireAuthorization(ClimateAccess.Policy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<ClimateOffResponse>()
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway);
        group.MapPost("/units/{id:guid}/state", ChangeAsync)
            .WithCommandAnswers()
            .AddOpenApiOperationTransformer(DescribeSetAsync);
        group.MapPut("/units/{id:guid}/off-timer", SetOffTimerAsync)
            .WithCommandAnswers();
        group.MapDelete("/units/{id:guid}/off-timer", ClearOffTimerAsync)
            .WithCommandAnswers();
        group.MapPut("/connection", ConnectAsync)
            .RequireAuthorization(ClimateAccess.Policy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .AddEndpointFilter<ClimateHolderFilter>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable);
        group.MapDelete("/connection", DisconnectAsync)
            .RequireAuthorization(ClimateAccess.Policy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .AddEndpointFilter<ClimateHolderFilter>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound);
        group.MapClimateEnergy();
    }

    private static RouteHandlerBuilder WithCommandAnswers(this RouteHandlerBuilder route) => route
        .RequireAuthorization(ClimateAccess.Policy)
        .RequireRateLimiting(RateLimitPolicies.Commands)
        .Produces<ClimateUnitResponse>()
        .ProducesProblem(StatusCodes.Status400BadRequest)
        .ProducesProblem(StatusCodes.Status404NotFound)
        .ProducesProblem(StatusCodes.Status409Conflict)
        .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
        .ProducesProblem(StatusCodes.Status429TooManyRequests)
        .ProducesProblem(StatusCodes.Status502BadGateway);

    /// <summary>O gerador não descreve um valor de tipo livre: sem isto o cliente gerado receberia um <c>set</c> sempre vazio.</summary>
    private static Task DescribeSetAsync(OpenApiOperation operation, OpenApiOperationTransformerContext context, CancellationToken cancellationToken)
    {
        if (context.Document?.Components?.Schemas?[nameof(ClimateChangeRequest)].Properties?["set"] is OpenApiSchema set)
        {
            set.AdditionalProperties = new OpenApiSchema
            {
                Type = JsonSchemaType.Boolean | JsonSchemaType.String | JsonSchemaType.Number | JsonSchemaType.Null,
            };
        }

        return Task.CompletedTask;
    }

    private static async Task<IResult> ReadAsync(ICurrentUser current, ClimateService climate, CancellationToken cancellationToken) =>
        current.UserId is { } userId
            ? TypedResults.Ok(await climate.ReadAsync(userId, cancellationToken))
            : ClimateProblems.Unauthenticated();

    private static async Task<IResult> TurnAllOffAsync(
        HttpResponse response, ICurrentUser current, ClimateService climate, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ClimateProblems.Unauthenticated();
        }

        var (refusal, units) = await climate.TurnAllOffAsync(userId, cancellationToken);
        return refusal is null ? TypedResults.Ok(new ClimateOffResponse(units)) : ClimateProblems.Of(refusal, response);
    }

    private static async Task<IResult> ChangeAsync(
        Guid id, ClimateChangeRequest change, HttpResponse response, ICurrentUser current, ClimateService climate, CancellationToken cancellationToken) =>
        change.Changes() switch
        {
            null => ClimateProblems.Invalid("set", "Mande cada função de um jeito só."),
            { Count: 0 } => ClimateProblems.Invalid("state", "Informe ao menos um campo para mudar."),
            var changes => await CommandAsync(id, changes, response, current, climate, cancellationToken),
        };

    private static async Task<IResult> SetOffTimerAsync(
        Guid id, ClimateOffTimerRequest timer, HttpResponse response, ICurrentUser current, ClimateService climate, CancellationToken cancellationToken) =>
        timer.Minutes is < 1 or > ClimateRules.MaxTimerMinutes
            ? ClimateProblems.Invalid("minutes", $"Use de 1 a {ClimateRules.MaxTimerMinutes} minutos.")
            : await CommandAsync(id, OffTimer(timer.Minutes), response, current, climate, cancellationToken);

    private static Task<IResult> ClearOffTimerAsync(
        Guid id, HttpResponse response, ICurrentUser current, ClimateService climate, CancellationToken cancellationToken) =>
        CommandAsync(id, OffTimer(null), response, current, climate, cancellationToken);

    private static Dictionary<string, object?> OffTimer(decimal? minutes) => new() { [ClimateCatalog.OffTimer] = minutes };

    private static async Task<IResult> CommandAsync(
        Guid id,
        IReadOnlyDictionary<string, object?> changes,
        HttpResponse response,
        ICurrentUser current,
        ClimateService climate,
        CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ClimateProblems.Unauthenticated();
        }

        var result = await climate.CommandAsync(userId, id, changes, cancellationToken);
        return result.Unit is { } unit ? TypedResults.Ok(unit) : ClimateProblems.Of(result, response);
    }

    private static async Task<IResult> ConnectAsync(
        ClimateConnectionRequest request, HttpContext context, ICurrentUser current, ClimateService climate, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ClimateProblems.Unauthenticated();
        }

        // O token vai num cabeçalho: só caracteres visíveis, sem espaço. A mensagem nunca repete o que chegou.
        var token = request.Token?.Trim() ?? string.Empty;
        if (token.Length is 0 or > MaxTokenLength || !token.All(c => c is > ' ' and <= '~'))
        {
            return ClimateProblems.Invalid("token", "Cole o token como o fabricante o mostrou.");
        }

        var country = request.Country?.ToUpperInvariant();
        if (country is not null && (country.Length != 2 || !country.All(char.IsAsciiLetterUpper)))
        {
            return ClimateProblems.Invalid("country", "Use as duas letras do país da conta.");
        }

        IReadOnlyList<string> countries = country is null ? ClimateCountries.Of(context.Request.Headers.AcceptLanguage) : [country];
        var result = await climate.ConnectAsync(userId, token, countries, cancellationToken);
        return result.Outcome == ClimateOutcome.Done ? TypedResults.NoContent() : ClimateProblems.Of(result, context.Response);
    }

    private static async Task<IResult> DisconnectAsync(ICurrentUser current, ClimateService climate, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ClimateProblems.Unauthenticated();
        }

        await climate.DisconnectAsync(userId, cancellationToken);
        return TypedResults.NoContent();
    }
}

internal static class ClimateProblems
{
    public static IResult Unauthenticated() =>
        Results.Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Sessão inválida ou expirada.");

    public static IResult NoConnection() =>
        Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Nenhuma conta do fabricante conectada.");

    public static IResult Invalid(string field, string message) =>
        ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]>(StringComparer.Ordinal) { [field] = [message] });

    public static IResult Of(ClimateResult result, HttpResponse response)
    {
        if (result.Outcome == ClimateOutcome.Busy)
        {
            response.Headers.RetryAfter = Math.Max(1, (int)Math.Ceiling(result.RetryAfter.TotalSeconds)).ToString(CultureInfo.InvariantCulture);
        }

        return result.Outcome switch
        {
            ClimateOutcome.NotFound => Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "Aparelho não encontrado."),
            ClimateOutcome.TokenRefused => Problem(
                StatusCodes.Status422UnprocessableEntity, "climate-token-refused", "Não foi possível conectar com este token."),
            ClimateOutcome.TermsPending => Problem(
                StatusCodes.Status422UnprocessableEntity, "climate-terms-pending", "Falta aceitar os termos no aplicativo do fabricante."),
            ClimateOutcome.KeyUnavailable => Problem(
                StatusCodes.Status503ServiceUnavailable, "climate-key-unavailable", "O servidor não consegue guardar um token agora."),
            ClimateOutcome.Offline => Problem(StatusCodes.Status409Conflict, "climate-unit-offline", "O aparelho está sem conexão."),
            ClimateOutcome.NotSupported => Problem(
                StatusCodes.Status422UnprocessableEntity, "climate-not-supported", "O aparelho não aceita este comando agora."),
            ClimateOutcome.Busy => Problem(
                StatusCodes.Status429TooManyRequests, "climate-busy", "O fabricante pediu uma pausa. Tente de novo daqui a pouco."),
            _ => Problem(StatusCodes.Status502BadGateway, "climate-maker-failed", "O fabricante não concluiu o pedido."),
        };
    }

    private static IResult Problem(int status, string type, string title) =>
        Results.Problem(statusCode: status, title: title, type: ProblemDetailsExtensions.TypeBase + type);
}
