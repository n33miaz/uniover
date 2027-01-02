using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>A passagem sem queda: a admissão da conexão candidata, a confirmação a ela e a saída da sessão que ela substituiu.</summary>
internal sealed partial class AgentHub
{
    /// <summary>O que a conexão candidata trouxe: o primeiro quadro (já validado), o id do hello e o <c>instanceId</c>; sem quadro, o motivo do descarte.</summary>
    private readonly record struct Admission(byte[]? Frame, Guid HelloId, Guid InstanceId, AgentCloseReason Reason);

    /// <summary>
    /// Espera o primeiro quadro da conexão candidata (por pouco tempo) e o confere ANTES de ela virar a atual. Só vale um
    /// <c>agent.hello.v1</c> do próprio agente com <c>handover: true</c> e um <c>instanceId</c> UUID não nulo; qualquer outra
    /// coisa, o silêncio ou a queda descartam a candidata sem tocar na conexão anterior.
    /// </summary>
    private async Task<Admission> AdmitCandidateAsync(IAgentSession candidate, CancellationToken cancellationToken)
    {
        using var wait = new CancellationTokenSource(options.Value.HandoverHelloWait, time);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, wait.Token);
        byte[]? frame;
        try
        {
            frame = await candidate.ReceiveAsync(linked.Token);
        }
        catch (OperationCanceledException)
        {
            return Dropped(cancellationToken.IsCancellationRequested ? AgentCloseReason.Shutdown : AgentCloseReason.Normal);
        }

        if (frame is null)
        {
            return Dropped(AgentCloseReason.Normal);
        }

        var validation = validator.Validate(frame);
        if (validation.IsFailure
            || !string.Equals(validation.Value.Type, AgentMessageTypes.AgentHelloV1, StringComparison.Ordinal)
            || !string.Equals(validation.Value.Source, $"agent:{candidate.AgentId}", StringComparison.Ordinal)
            || !string.Equals(validation.Value.Target, OutboundEnvelopeFactory.ApiEndpoint, StringComparison.Ordinal))
        {
            return Dropped(AgentCloseReason.PolicyViolation);
        }

        var body = validation.Value.Body;
        if (!handoverEnabled)
        {
            // A descoberta pode já ter sido desligada, mas ela não é a fronteira de segurança:
            // uma candidata que alcance a rota própria também não pode promover uma passagem.
            return Dropped(AgentCloseReason.PolicyViolation);
        }
        if (!body.TryGetProperty("handover", out var flag)
            || flag.ValueKind != JsonValueKind.True
            || !TryReadInstanceId(body, out var instanceId))
        {
            // Hello comum (ou com handover falso, ou sem instanceId válido) de uma conexão que se disse candidata: a candidata não
            // substitui ninguém. Quem quer ser uma conexão comum conecta sem o cabeçalho.
            return Dropped(AgentCloseReason.PolicyViolation);
        }

        if (body.TryGetProperty("swapFrom", out var leaving)
            && string.Equals(leaving.GetString(), InstanceId, StringComparison.Ordinal))
        {
            // O tráfego ainda não trocou: o agente alcançou a mesma instância que o avisou. Tenta de novo; a atual não é tocada.
            return Dropped(AgentCloseReason.Shutdown);
        }

        return new Admission(frame, validation.Value.Id, instanceId, AgentCloseReason.Normal);
    }

    private static Admission Dropped(AgentCloseReason reason) => new(null, Guid.Empty, Guid.Empty, reason);

    /// <summary>O <c>instanceId</c> da passagem: um UUID não nulo (o contrato também o exige quando há <c>handover: true</c>).</summary>
    private static bool TryReadInstanceId(JsonElement body, out Guid instanceId)
    {
        instanceId = Guid.Empty;
        return body.TryGetProperty("instanceId", out var instance)
            && instance.ValueKind == JsonValueKind.String
            && Guid.TryParse(instance.GetString(), out instanceId)
            && instanceId != Guid.Empty;
    }

    /// <summary>
    /// A confirmação da promoção, só para a candidata que a pediu: leva o <c>instanceId</c> e responde ao id do hello. Returns whether it
    /// was sent: without it the agent stays on the old link, so the candidate must not take its place.
    /// </summary>
    private async Task<bool> TrySendHandoverAcceptedAsync(IAgentSession session, Admission admission, CancellationToken cancellationToken)
    {
        var body = new JsonObject { ["instanceId"] = admission.InstanceId.ToString() };
        var ack = factory.Create(
            AgentMessageTypes.AgentHandoverAcceptedV1, session.AgentId, admission.HelloId, JsonSerializer.SerializeToElement(body));
        try
        {
            if (ack.IsSuccess && await session.SendAsync(ack.Value.Json, cancellationToken))
            {
                return true;
            }
        }
        catch (OperationCanceledException)
        {
            // The API is stopping: the candidate is told to try again, like the one that could not be reached.
        }

        LogHandoverAckNotSent(session.AgentId);
        return false;
    }

    /// <summary>
    /// Fecha com 4410 a sessão que a passagem tirou do lugar, depois de esperar (até <see cref="DevicesTransportOptions.DrainWait"/>)
    /// os comandos que ela recebeu terminarem: o resultado só chega pela conexão que o recebeu, e fechá-la já o perderia.
    /// </summary>
    private async Task CloseAfterItsRepliesAsync(IAgentSession previous, CancellationToken cancellationToken)
    {
        // A command that had chosen this link and has not left yet goes through the new one: here its reply could be lost.
        correlator.StopSending(previous);
        try
        {
            await correlator.WaitForRepliesOnAsync(previous.AgentId, previous, options.Value.DrainWait, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            // A API está parando: fecha já.
        }

        await CloseQuietlyAsync(previous, AgentCloseReason.Handover);
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não consegui enviar a confirmação da passagem ao agente {AgentId}; ele segue candidato e se reapresenta ao reconectar.")]
    private partial void LogHandoverAckNotSent(string agentId);

    [LoggerMessage(Message = "Candidata à passagem do agente {AgentId} descartada ({Reason}); a conexão anterior segue como a atual.")]
    private partial void LogCandidateDropped(LogLevel level, string agentId, AgentCloseReason reason);

    [LoggerMessage(Level = LogLevel.Information, Message = "Agente {AgentId}: uma versão nova assumiu a conexão (passagem), a anterior encerra sem reconectar.")]
    private partial void LogHandover(string agentId);
}
