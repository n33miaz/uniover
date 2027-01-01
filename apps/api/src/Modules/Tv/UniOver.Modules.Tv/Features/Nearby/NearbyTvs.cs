using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Nearby;

/// <summary>Uma TV compatível que o computador achou na rede dele; o <c>Id</c> é opaco (nunca endereço nem MAC).</summary>
internal sealed record NearbyTv(string Id, string Kind, string? Name, bool Controlled);

/// <summary>
/// <c>Status</c>: <c>ok</c> (a lista veio, talvez vazia), <c>offline</c> (o computador não está conectado),
/// <c>unsupported</c> (o agente dele é antigo e não procura), <c>busy</c> (já há uma procura em andamento) ou
/// <c>failed</c> (não respondeu a tempo ou não conseguiu).
/// </summary>
internal sealed record NearbyTvsResponse(string Status, IReadOnlyList<NearbyTv> Items);

/// <summary>
/// Ao adicionar uma TV, a pessoa vê primeiro as TVs que o computador escolhido achou na rede local dele. É só leitura (o
/// agente lê a identificação das TVs) e só nos computadores que a própria conta pareou (<see cref="TvLinkedAgents"/>),
/// qualquer que seja o papel dela, ou, quando o pedido o nomeia, num compartilhado com ela e livre (<see cref="TvSharedPcs"/>).
/// </summary>
internal sealed class NearbyTvsHandler(
    ITvDiscoveryReports reports, ITvCommandSender sender, IAgentPresenceReader presence, ITvCommandAudit audit,
    NearbyTvChoices choices, TimeProvider time)
{
    /// <summary>A varredura do /24 leva até uns 8 s por placa de rede; com folga para o agente responder.</summary>
    public static readonly TimeSpan SearchTimeout = TimeSpan.FromSeconds(30);

    /// <summary>Folga para a lista chegar depois do resultado do comando (o agente manda a lista antes).</summary>
    public static readonly TimeSpan ListGrace = TimeSpan.FromSeconds(2);

    public async Task<NearbyTvsResponse> SearchAsync(TvCommandOrigin origin, string agentSlug, CancellationToken cancellationToken)
    {
        var info = presence.Get(agentSlug);
        if (info is null || !info.Connected)
        {
            return new NearbyTvsResponse("offline", []);
        }

        if (!info.Capabilities.Contains(TvCapabilities.DiscoveryV1, StringComparer.Ordinal))
        {
            return new NearbyTvsResponse("unsupported", []);
        }

        using var ticket = reports.TryBegin(agentSlug);
        if (ticket is null)
        {
            return new NearbyTvsResponse("busy", []);
        }

        var mark = choices.Mark(agentSlug);
        var outcome = await sender.RequestAsync(agentSlug, TvMessages.Discover(ticket.RequestId), SearchTimeout, cancellationToken);
        var list = outcome.IsDelivered ? await ticket.WaitAsync(ListGrace, cancellationToken) : null;
        await RecordAsync(origin, agentSlug, outcome, list is not null, cancellationToken);
        if (list is null)
        {
            return new NearbyTvsResponse("failed", []);
        }

        choices.Saw(agentSlug, origin.UserId, mark, [.. list.Where(tv => tv.Controlled).Select(tv => tv.Id)]);
        return new NearbyTvsResponse("ok", [.. list.Select(tv => new NearbyTv(tv.Id, tv.Kind, tv.Name, tv.Controlled))]);
    }

    private async Task RecordAsync(TvCommandOrigin origin, string agentSlug, TvSendOutcome outcome, bool listed, CancellationToken cancellationToken)
    {
        var ok = outcome.IsDelivered && listed;
        await audit.RecordAsync(
            CommandAuditEntry.Create(
                origin.UserId, agentSlug, TvCommandNames.Discover, null, ok,
                ok ? null : outcome.ErrorCode ?? outcome.Status.ToString(), (int)outcome.Latency.TotalMilliseconds,
                origin.Client, time.GetUtcNow(), Guid.Empty),
            cancellationToken);
    }
}

internal static class NearbyTvsEndpoint
{
    public static void MapNearbyTvs(this IEndpointRouteBuilder group) =>
        group.MapGet("/tvs/nearby", SearchAsync).RequireAuthorization(TvAuth.Module)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .Produces<NearbyTvsResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

    private static async Task<IResult> SearchAsync(
        string? agent, ICurrentUser current, HttpContext http, NearbyTvsHandler handler, TvLinkedAgents linked,
        TvSharedPcs sharedPcs, SharedPcHolds holds, IAgentPresenceReader presence, NearbyPcResolver resolver, CancellationToken cancellationToken)
    {
        if (TvHttp.OriginOf(current, http) is not { } origin)
        {
            return TvProblems.Unauthenticated();
        }

        // No PC named: the API picks the one on the phone's network, else the most recently seen connected one.
        if (string.IsNullOrEmpty(agent))
        {
            var choice = await resolver.ResolveAsync(origin.UserId, origin.Client.Ip, cancellationToken);
            return choice.Slug is null
                ? TypedResults.Ok(new NearbyTvsResponse("offline", []))
                : TypedResults.Ok(await handler.SearchAsync(origin, choice.Slug, cancellationToken));
        }

        if (!BindAgentValidator.IsPlausibleSlug(agent))
        {
            return Results.Problem(statusCode: StatusCodes.Status400BadRequest, title: BindAgentValidator.AgentRefused);
        }

        if (await linked.IsLinkedAsync(origin.UserId, agent!, cancellationToken))
        {
            return TypedResults.Ok(await handler.SearchAsync(origin, agent!, cancellationToken));
        }

        // A PC this account neither paired nor was given is not scanned: the same answer as a PC that does not exist.
        switch (await sharedPcs.AccessAsync(origin.UserId, agent!, cancellationToken))
        {
            case SharedPcAccess.None:
                return Results.Problem(statusCode: StatusCodes.Status404NotFound, title: "PC não encontrado.");
            case SharedPcAccess.InUse:
                return TvProblems.AgentInUse();
        }

        var session = presence.Get(agent!)?.SessionId;
        var found = await handler.SearchAsync(origin, agent!, cancellationToken);
        if (!found.Items.Any(tv => tv.Controlled) || holds.Of(agent!) is { ChoseTv: true } hold && hold.UserId == origin.UserId)
        {
            return TypedResults.Ok(found);
        }

        // The connector drives one of them, although its hello did not say so.
        holds.NoteDriving(agent!, session);
        return TvProblems.AgentInUse();
    }
}
