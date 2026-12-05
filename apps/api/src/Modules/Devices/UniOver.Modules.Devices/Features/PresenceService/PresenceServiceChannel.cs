using System.Text.Json;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.PresenceService;

/// <summary>
/// Conduz a conexão do serviço de presença (ADR 0025). É um canal de uma direção e um tipo só: cada quadro passa pelo
/// contrato antes de qualquer efeito e precisa ser <c>presence.state.v1</c> do próprio agente para a API. Qualquer outra
/// coisa fecha a conexão por política na hora (o serviço é nosso e manda só esse tipo). A API nunca escreve por aqui.
/// </summary>
internal sealed partial class PresenceServiceChannel(
    AgentEnvelopeValidator validator,
    PresenceServiceStates states,
    TimeProvider time,
    ILogger<PresenceServiceChannel> logger) : IPresenceSessionHandler
{
    public async Task RunAsync(IAgentSession session, PresenceAdmission admission, CancellationToken stopping)
    {
        ArgumentNullException.ThrowIfNull(session);

        if (!states.TryAttach(session, admission, out var replaced))
        {
            // O token foi retirado (ou o agente revogado) entre a validação e este registro.
            LogRevokedBeforeAttach(session.AgentId);
            await session.CloseAsync(AgentCloseReason.Revoked, CancellationToken.None);
            return;
        }

        if (replaced is not null)
        {
            await replaced.CloseAsync(AgentCloseReason.Replaced, CancellationToken.None);
        }

        LogConnected(session.AgentId);
        try
        {
            while (true)
            {
                var frame = await session.ReceiveAsync(stopping);
                if (frame is null)
                {
                    return;
                }

                var refusal = Accept(session, frame);
                if (refusal is not null)
                {
                    LogRefused(session.AgentId, refusal);
                    await session.CloseAsync(AgentCloseReason.PolicyViolation, CancellationToken.None);
                    return;
                }
            }
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested)
        {
            // A API está parando: a sessão já mandou o fechamento de reinício ao serviço, que volta sozinho.
        }
        finally
        {
            states.Detach(session);
            LogDisconnected(session.AgentId);
        }
    }

    /// <summary>Nulo quando o quadro foi aceito e gravado; senão, o motivo (um código fixo, sem nada do conteúdo).</summary>
    private string? Accept(IAgentSession session, byte[] frame)
    {
        var validation = validator.Validate(frame);
        if (validation.IsFailure)
        {
            return validation.Error.Code;
        }

        var envelope = validation.Value;
        if (!string.Equals(envelope.Type, AgentMessageTypes.PresenceStateV1, StringComparison.Ordinal))
        {
            return "wrong_type";
        }

        // O slug vem do token, nunca do que o serviço escreve.
        if (!string.Equals(envelope.Source, $"agent:{session.AgentId}", StringComparison.Ordinal))
        {
            return "source_mismatch";
        }

        if (!string.Equals(envelope.Target, OutboundEnvelopeFactory.ApiEndpoint, StringComparison.Ordinal))
        {
            return "target_mismatch";
        }

        // O esquema já garantiu tipos e faixas; o relógio é o da API, nunca o do PC.
        var body = envelope.Body;
        var now = time.GetUtcNow();
        var uptime = TimeSpan.FromSeconds(body.GetProperty("uptimeSeconds").GetInt64());
        states.Record(session, new PresenceServiceReport(
            BootedAt: now - uptime,
            Session: Text(body, "session"),
            Agent: Text(body, "agent"),
            ServiceVersion: Text(body, "serviceVersion"),
            ReportedAt: now));
        return null;
    }

    private static string Text(JsonElement body, string name) => body.GetProperty(name).GetString()!;

    [LoggerMessage(Level = LogLevel.Information, Message = "Serviço de presença do agente {AgentId} conectado.")]
    private partial void LogConnected(string agentId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Serviço de presença do agente {AgentId} desconectado.")]
    private partial void LogDisconnected(string agentId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Serviço de presença do agente {AgentId} recusado: a revogação veio depois da validação do token.")]
    private partial void LogRevokedBeforeAttach(string agentId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Serviço de presença do agente {AgentId} mandou um quadro recusado ({Reason}); a conexão foi fechada.")]
    private partial void LogRefused(string agentId, string reason);
}
