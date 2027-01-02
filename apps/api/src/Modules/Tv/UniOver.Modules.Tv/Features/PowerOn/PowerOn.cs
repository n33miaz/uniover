using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Features.Wake;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.PowerOn;

internal sealed record PowerOnCommand(TvCommandOrigin Origin);

/// <summary>Desfechos que a tela recebe num 200. Fora de <see cref="On"/>, são os códigos com que o agente responde.</summary>
internal static class PowerOnOutcomes
{
    /// <summary>O agente apertou a tecla uma vez e a TV confirmou que ligou.</summary>
    public const string On = "on";

    /// <summary>A TV já estava ligada e nada foi enviado a ela.</summary>
    public const string AlreadyOn = "already_on";

    /// <summary>A TV estava fora da rede: o sinal de ligar saiu e ninguém esperou por ela.</summary>
    public const string Waking = "waking";

    /// <summary>A TV não disse se está ligada, antes ou depois da tecla.</summary>
    public const string Uncertain = "uncertain";
}

/// <summary>Resposta de um pedido de ligar entregue: como a de qualquer comando, mais o desfecho.</summary>
internal sealed record TvPowerOnOk(
    bool Ok,
    [property: JsonNumberHandling(JsonNumberHandling.Strict)] int LatencyMs,
    string Outcome);

internal sealed class PowerOnHandler(
    TvCommandRunner runner, WakeHandler wake, NearbyTvIds nearbyIds, IAgentPresenceReader presence, IOptions<TvModuleOptions> options)
{
    /// <summary>
    /// Liga a TV pelo agente. O desfecho é nulo quando o agente não declara <see cref="TvCapabilities.PowerOnV1"/> (ele só
    /// recebeu o aquecimento de <c>/wake</c>, que não liga nada) e quando o pedido falhou. A TV whose PC is on another one is turned on
    /// by that PC, which gets its id and sends nothing to the other.
    /// </summary>
    public async Task<(TvSendOutcome Send, string? Outcome)> HandleAsync(PowerOnCommand command, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(command);

        var target = await runner.ResolveTargetAsync(cancellationToken);
        if (await nearbyIds.ForPowerOnAsync(target, cancellationToken) is not { } pc)
        {
            return (target.WithoutPc, null);
        }

        // The agent that turns on a named TV knows the message, so only the PC that drives the TV asked may get here without it.
        if (string.IsNullOrWhiteSpace(pc.AgentSlug)
            || presence.Get(pc.AgentSlug)?.Capabilities.Contains(TvCapabilities.PowerOnV1, StringComparer.Ordinal) != true)
        {
            return (await wake.HandleAsync(new WakeCommand(command.Origin), cancellationToken), null);
        }

        var parkedOn = target.IsAppOnly ? pc.AgentSlug : null;
        // O tempo de abrir a sessão, ler a energia e confirmar é o mesmo do desligar.
        var send = await runner.RunAsync(
            command.Origin,
            TvCommandNames.Wake,
            null,
            TvMessages.PowerOn(pc.TvId),
            waitForReply: true,
            cancellationToken,
            options.Value.PowerOffTimeout,
            auditCommand: false,
            parkedOn: parkedOn);
        var outcome = send switch
        {
            { IsDelivered: true } => PowerOnOutcomes.On,
            {
                Status: TvSendStatus.CommandFailed,
                ErrorCode: PowerOnOutcomes.AlreadyOn or PowerOnOutcomes.Waking or PowerOnOutcomes.Uncertain
            } => send.ErrorCode,
            _ => null,
        };

        // Já ligada e ligando chegam como código do agente, mas para a trilha não são falhas.
        var recorded = outcome is PowerOnOutcomes.AlreadyOn or PowerOnOutcomes.Waking ? TvSendOutcome.Ok(send.Latency) : send;
        await runner.RecordAsync(command.Origin, TvCommandNames.Wake, "POWER", recorded, parkedOn);
        return (send, outcome);
    }
}

internal static class PowerOnEndpoint
{
    public static void MapPowerOn(this IEndpointRouteBuilder group) =>
        group.MapPost("/power/on", HandleAsync).RequireAuthorization(TvAuth.Control)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .ServeTvWithoutPc()
            .Produces<TvPowerOnOk>()
            .Produces(StatusCodes.Status202Accepted)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status502BadGateway)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable)
            .ProducesProblem(StatusCodes.Status504GatewayTimeout);

    private static async Task<IResult> HandleAsync(
        ICurrentUser current, HttpContext http, PowerOnHandler handler, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        var (send, outcome) = await handler.HandleAsync(new PowerOnCommand(origin), cancellationToken);
        if (outcome is not null)
        {
            return TypedResults.Ok(new TvPowerOnOk(true, (int)send.Latency.TotalMilliseconds, outcome));
        }

        return send.IsDelivered ? TypedResults.Accepted((string?)null) : TvProblems.Fail(send);
    }
}
