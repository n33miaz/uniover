using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Inputs;

/// <summary>
/// Uma entrada da TV: <c>Kind</c> é <c>hdmi</c>, <c>av</c>, <c>antenna</c> ou <c>other</c>; <c>Name</c>, o nome que a TV dá.
/// </summary>
internal sealed record TvInputView(
    string Id,
    string Kind,
    [property: System.Text.Json.Serialization.JsonNumberHandling(System.Text.Json.Serialization.JsonNumberHandling.Strict)] int? Number,
    string? Name);

/// <summary>As entradas que a TV disse ter (vazia se ela não lista nenhuma) e a que está na tela, se ela diz.</summary>
internal sealed record TvInputsResponse(IReadOnlyList<TvInputView> Inputs, string? Current);

/// <param name="InputId">Um id da lista de entradas desta TV.</param>
internal sealed record SelectTvInputRequest(string? InputId);

/// <summary>
/// Lê as entradas da TV e troca para uma delas, sem saber de que família ela é. Só para agente que declarou
/// <c>tv.inputs.v1</c>: aos outros nada é enviado e o app fica com a tecla que abre o menu da TV.
/// </summary>
internal sealed class TvInputsHandler(TvCommandRunner runner, IAgentPresenceReader presence, ITvInputReports reports)
{
    /// <summary>Folga para a lista chegar depois do resultado do comando (o agente a manda antes).</summary>
    public static readonly TimeSpan ListGrace = TimeSpan.FromSeconds(2);

    /// <summary>Nulo: o agente se apresentou sem a capacidade e nada foi enviado.</summary>
    public async Task<(TvSendOutcome Outcome, TvInputList? List)?> RefreshAsync(TvCommandOrigin origin, CancellationToken cancellationToken)
    {
        var target = await runner.ResolveTargetAsync(cancellationToken);
        if (LacksInputs(target.AgentSlug))
        {
            return null;
        }

        // Só leitura: não deixa linha na trilha.
        return await reports.RequestAsync(
            target.AgentSlug,
            requestId => runner.RunAsync(
                origin, AgentCommand, null, TvMessages.RefreshInputs(requestId), waitForReply: true, cancellationToken, auditCommand: false),
            ListGrace,
            cancellationToken);
    }

    public async Task<TvSendOutcome?> SelectAsync(TvCommandOrigin origin, string inputId, CancellationToken cancellationToken)
    {
        var target = await runner.ResolveTargetAsync(cancellationToken);
        return LacksInputs(target.AgentSlug)
            ? null
            : await runner.RunAsync(
                origin, TvCommandNames.InputSelect, inputId, TvMessages.SelectInput(inputId), waitForReply: true, cancellationToken);
    }

    private const string AgentCommand = "tv.inputs.refresh";

    // Agente que nunca se apresentou segue para o comando, que responde "fora do ar" como em qualquer outro.
    private bool LacksInputs(string? agentSlug) =>
        !string.IsNullOrWhiteSpace(agentSlug)
        && presence.Get(agentSlug) is { } info
        && !info.Capabilities.Contains(TvCapabilities.InputsV1, StringComparer.Ordinal);
}

internal static partial class TvInputsEndpoint
{
    public const string UnsupportedType = "inputs-unsupported";

    [GeneratedRegex(@"\A[A-Za-z0-9._:/$-]{1,255}\z")]
    private static partial Regex InputId();

    public static void MapTvInputs(this IEndpointRouteBuilder group)
    {
        Describe(group.MapPost("/inputs/refresh", RefreshAsync)).Produces<TvInputsResponse>();
        Describe(group.MapPost("/inputs/select", SelectAsync)).Produces<TvCommandOk>()
            .ProducesProblem(StatusCodes.Status400BadRequest);
    }

    private static RouteHandlerBuilder Describe(RouteHandlerBuilder route) =>
        route.RequireAuthorization(TvAuth.Control)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    private static async Task<IResult> RefreshAsync(
        ICurrentUser current, HttpContext http, TvInputsHandler handler, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        return await handler.RefreshAsync(origin, cancellationToken) switch
        {
            null => Unsupported(),
            { List: { } list } => TypedResults.Ok(new TvInputsResponse(
                [.. list.Items.Select(i => new TvInputView(i.Id, i.Kind, i.Number, i.Name))], list.Current)),
            { } failed => TvProblems.Fail(failed.Outcome),
        };
    }

    private static async Task<IResult> SelectAsync(
        SelectTvInputRequest request, ICurrentUser current, HttpContext http, TvInputsHandler handler, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        if (request.InputId is not { } inputId || !InputId().IsMatch(inputId))
        {
            return ProblemDetailsExtensions.ValidationProblem(
                new Dictionary<string, string[]> { ["inputId"] = ["Escolha uma entrada da lista da TV."] });
        }

        return await handler.SelectAsync(origin, inputId, cancellationToken) is { } outcome
            ? TvProblems.ToResult(outcome)
            : Unsupported();
    }

    private static IResult Unsupported() =>
        Results.Problem(
            statusCode: StatusCodes.Status409Conflict,
            title: "Esta TV não lista as entradas pelo app.",
            type: ProblemDetailsExtensions.TypeBase + UnsupportedType);
}
