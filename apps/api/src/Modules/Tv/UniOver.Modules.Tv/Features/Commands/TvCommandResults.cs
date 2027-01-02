using Microsoft.AspNetCore.Http;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Commands;

/// <summary>Resposta de um comando entregue: o agente respondeu <c>ok</c> e quanto tempo levou.</summary>
internal sealed record TvCommandOk(bool Ok, [property: System.Text.Json.Serialization.JsonNumberHandling(System.Text.Json.Serialization.JsonNumberHandling.Strict)] int LatencyMs)
{
    public static TvCommandOk From(TvSendOutcome outcome)
    {
        ArgumentNullException.ThrowIfNull(outcome);
        return new TvCommandOk(true, (int)outcome.Latency.TotalMilliseconds);
    }
}

/// <summary>Como cada falha de comando vira <c>ProblemDetails</c> (tipos estáveis que a tela reconhece).</summary>
internal static class TvProblems
{
    public const string AgentOfflineType = "agent-offline";
    public const string AgentTimeoutType = "agent-timeout";
    public const string CommandFailedType = "command-failed";
    public const string AgentNotConfiguredType = "agent-not-configured";
    public const string AppOnlyType = "tv-app-only";
    public const string JoinedType = "tv-joined";
    public const string ShortcutDisabledType = "shortcut-disabled";
    public const string InternalType = "internal-error";
    public const string AccessNotReadyType = "tv-access-not-ready";

    /// <summary>Inside the API only: the TV has no PC because its PC is on another TV now.</summary>
    public const string AwayCode = "tv_away";

    private const string AwayTitle = "O computador desta TV está em outra TV agora. Abra esta TV no UniOver para usá-la.";

    public const string PermissionScreenRequiredDetail =
        "Abra de novo o UniOver no celular e tente outra vez: a TV só mostra o pedido com a tela de espera aberta.";

    /// <summary>Status, tipo e título de uma falha. Separado de <see cref="Fail"/> para ser testado sem HTTP.</summary>
    public static (int Status, string Type, string Title) Describe(TvSendStatus status) => status switch
    {
        TvSendStatus.AgentOffline => (StatusCodes.Status503ServiceUnavailable, AgentOfflineType, "O agente da TV não está conectado."),
        TvSendStatus.AgentTimeout => (StatusCodes.Status504GatewayTimeout, AgentTimeoutType, "O agente da TV não respondeu a tempo."),
        TvSendStatus.CommandFailed => (StatusCodes.Status502BadGateway, CommandFailedType, "A TV não executou o comando."),
        TvSendStatus.NotConfigured => (StatusCodes.Status503ServiceUnavailable, AgentNotConfiguredType, "Nenhum agente está configurado para controlar a TV."),
        // Not a 503: nothing is out of the air, and trying again from here never works.
        TvSendStatus.AppOnly => (StatusCodes.Status422UnprocessableEntity, AppOnlyType, "Esta TV só responde ao app, no celular que está na mesma rede que ela."),
        _ => (StatusCodes.Status500InternalServerError, InternalType, "Não foi possível montar o comando."),
    };

    /// <summary>One PC drives one TV: the answer to putting a second TV on it.</summary>
    public static IResult AgentInUse() =>
        Results.Problem(statusCode: StatusCodes.Status409Conflict, title: "O agente já controla outra TV.");

    public static IResult Fail(TvSendOutcome outcome)
    {
        ArgumentNullException.ThrowIfNull(outcome);

        var (status, type, title) = Describe(outcome.Status);
        if (outcome is { Status: TvSendStatus.AppOnly, ErrorCode: AwayCode })
        {
            title = AwayTitle;
        }

        // O código do agente (ex.: TV_UNREACHABLE) ajuda a tela e o log; o texto livre dele não sai da API.
        Dictionary<string, object?>? extensions = outcome.Status == TvSendStatus.CommandFailed && outcome.ErrorCode is { Length: > 0 } code
            ? new Dictionary<string, object?> { ["agentError"] = code }
            : null;
        if (outcome.Status == TvSendStatus.AgentOffline && outcome.ErrorCode == TvCommandRunner.AgentReconnectingCode)
        {
            // O PC caiu há pouco e ainda conta como conectado: a tela diz "reconectando", não "desligado".
            extensions = new Dictionary<string, object?> { ["reconnecting"] = true };
        }
        else if (outcome.Status == TvSendStatus.AgentOffline && outcome.ErrorCode == AgentErrors.StalledCode)
        {
            // Conectado, mas mudo (laço parado): a tela nova diz "PC lento" por `stalled`; a de antes, em cache no celular, lê
            // `reconnecting` e diz "reconectando", sem marcar o PC como desligado.
            extensions = new Dictionary<string, object?> { ["reconnecting"] = true, ["stalled"] = true };
        }

        // Agente novo com página antiga (sem a tela de espera): o pedido não chega à TV e a pessoa precisa saber o que fazer.
        var detail = outcome.Status == TvSendStatus.CommandFailed
            && string.Equals(outcome.ErrorCode, TvAgentCodes.PermissionScreenRequired, StringComparison.Ordinal)
            ? PermissionScreenRequiredDetail
            : null;

        return Results.Problem(
            statusCode: status, title: title, detail: detail, type: ProblemDetailsExtensions.TypeBase + type, extensions: extensions);
    }

    /// <summary>Which TVs the account sees is not known yet (<see cref="Selection.ImplicitAccessGate"/>): neither "none" nor "not found".</summary>
    public static IResult AccessNotReady() =>
        Results.Problem(
            statusCode: StatusCodes.Status503ServiceUnavailable, title: "As TVs ainda não estão disponíveis. Tente de novo em instantes.",
            type: ProblemDetailsExtensions.TypeBase + AccessNotReadyType);

    /// <summary>The 404 of a TV the account does not see. Only with <paramref name="joinedInto"/>, one it sees, it says where the record went.</summary>
    public static IResult NotFound(Guid? joinedInto) => joinedInto is null
        ? Results.NotFound()
        : Results.Problem(
            statusCode: StatusCodes.Status404NotFound, title: "Esta TV agora é uma só com a do computador.",
            type: ProblemDetailsExtensions.TypeBase + JoinedType, extensions: new Dictionary<string, object?> { ["tvId"] = joinedInto });

    public static IResult Unauthenticated() =>
        Results.Problem(statusCode: StatusCodes.Status401Unauthorized, title: "Sessão inválida ou expirada.");

    /// <summary>200 com o resultado do comando ou o problema correspondente.</summary>
    public static IResult ToResult(TvSendOutcome outcome) =>
        outcome.IsDelivered ? TypedResults.Ok(TvCommandOk.From(outcome)) : Fail(outcome);
}

/// <summary>Ponte entre a requisição HTTP e os handlers, que só recebem valores simples.</summary>
internal static class TvHttp
{
    public static ClientInfo ClientOf(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);

        // O IP já vem corrigido pelos forwarded headers quando ligados; o User-Agent é texto do cliente e é truncado na gravação.
        return new ClientInfo(
            http.Connection.RemoteIpAddress?.ToString(),
            http.Request.Headers.UserAgent.ToString() is { Length: > 0 } agent ? agent : null);
    }

    public static TvCommandOrigin? OriginOf(ICurrentUser current, HttpContext http) =>
        current.UserId is { } userId ? new TvCommandOrigin(userId, ClientOf(http), OperationId: OperationOf(http)) : null;

    /// <summary>The id of the touch, as the app sent it; null without one (an earlier app) or with anything that is not an id.</summary>
    private static string? OperationOf(HttpContext http) =>
        http.Request.Headers[AgentOperations.Header].ToString() is var sent && AgentOperations.IsValid(sent) ? sent : null;
}
