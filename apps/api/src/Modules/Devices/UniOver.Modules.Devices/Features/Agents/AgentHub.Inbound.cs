using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Beacons;
using UniOver.Modules.Devices.Features.Diagnostics;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Ports;
using UniOver.SharedKernel;
using UniOver.SharedKernel.Diagnostics;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>O que o hub faz com cada mensagem recebida: guarda, entrega ao tratador ou recusa.</summary>
internal sealed partial class AgentHub
{
    /// <summary>
    /// O registro do agente chega antes do resultado do comando e é entregue a quem o pediu, pelo <c>requestId</c> e
    /// pelo agente. O texto nunca vai para o log da API.
    /// </summary>
    private void CompleteLogs(string agentId, ValidatedEnvelope envelope)
    {
        var body = envelope.Body;
        var report = new AgentLogReport(
            body.GetProperty("text").GetString()!,
            body.GetProperty("lines").GetInt32(),
            body.GetProperty("truncated").GetBoolean(),
            body.GetProperty("at").GetDateTimeOffset());
        if (!logReports.Complete(agentId, body.GetProperty("requestId").GetGuid(), report))
        {
            LogLogsDiscarded(agentId);
        }
    }

    /// <summary>
    /// Guarda as ocorrências que o agente contou sobre si. Falha do banco não derruba a conexão (é informativo) e o texto
    /// do agente nunca vai para o log, só o tipo do erro.
    /// </summary>
    private async Task RecordDiagnosticsAsync(string agentId, ValidatedEnvelope envelope, CancellationToken cancellationToken)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var store = scope.ServiceProvider.GetRequiredService<AgentDiagnosticsStore>();
            await store.RecordAsync(agentId, AgentDiagnosticsStore.Parse(envelope.Body), cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
#pragma warning disable CA1031 // Os diagnósticos são informativos: falha do banco não pode derrubar a conexão do agente.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogDiagnosticsFailed(agentId, ex.GetType().Name);
        }
    }

    private async Task ClearHelloRefusalAsync(string agentId, CancellationToken cancellationToken)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var store = scope.ServiceProvider.GetRequiredService<AgentBeaconStore>();
            await store.ClearProtocolRejectionAsync(agentId, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
#pragma warning disable CA1031 // Limpar a recusa é informativo: falha do banco não pode derrubar a conexão do agente.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogHelloRefusalNotRecorded(agentId, ex.GetType().Name);
        }
    }

    private async Task RecordHelloRefusedAsync(string agentId, CancellationToken cancellationToken)
    {
        try
        {
            using var scope = scopes.CreateScope();
            var store = scope.ServiceProvider.GetRequiredService<AgentBeaconStore>();
            await store.TryRecordRejectionAsync(agentId, BeaconRejection.Protocol, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
#pragma warning disable CA1031 // Anotar a recusa é informativo: falha do banco não pode derrubar a conexão do agente.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogHelloRefusalNotRecorded(agentId, ex.GetType().Name);
        }
    }

    private void CompleteRequest(string agentId, ValidatedEnvelope envelope)
    {
        // O esquema exige correlationId neste tipo.
        var commandId = envelope.CorrelationId!.Value;
        var ok = envelope.Body.GetProperty("ok").GetBoolean();
        Error? error = null;
        if (!ok && envelope.Body.TryGetProperty("error", out var failure))
        {
            error = new Error(failure.GetProperty("code").GetString()!, failure.GetProperty("message").GetString()!);
        }

        // O aviso ao dono só existe no resultado ok (o contrato o proíbe numa falha).
        var notice = ok && envelope.Body.TryGetProperty("notice", out var noticeElement) && noticeElement.ValueKind == JsonValueKind.String
            ? noticeElement.GetString()
            : null;

        if (!correlator.TryComplete(agentId, commandId, new AgentReply(commandId, ok, error, notice)))
        {
            // Atrasada (o prazo já passou), repetida ou de um comando que não é deste agente: não há quem espere.
            LogReplyDiscarded(agentId, commandId);
        }
    }

    private async Task DispatchAsync(string agentId, ValidatedEnvelope envelope, CancellationToken cancellationToken)
    {
        // Um escopo por mensagem: a conexão dura horas e os tratadores podem depender de serviços com escopo.
        using var scope = scopes.CreateScope();
        var handlers = scope.ServiceProvider.GetServices<IAgentMessageHandler>()
            .Where(h => h.HandledTypes.Contains(envelope.Type))
            .ToList();
        if (handlers.Count == 0)
        {
            // Mensagem válida que ninguém trata ainda (ex.: estado da TV antes do módulo existir): só registra e descarta.
            LogUnhandled(agentId, envelope.Type);
            return;
        }

        var message = new InboundMessage(
            agentId, envelope.Id, envelope.Type, envelope.CorrelationId, envelope.Timestamp, envelope.Body);
        foreach (var handler in handlers)
        {
            try
            {
                await handler.HandleAsync(message, cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                // Falha de quem trata não derruba a conexão do agente nem impede os outros tratadores.
                LogHandlerFailed(agentId, envelope.Type, ErrorDetail.Stack(ex));
            }
        }
    }

    private async Task<bool> RefuseAsync(
        IAgentSession session, byte[] frame, string reason, Queue<DateTimeOffset> refusals, CancellationToken cancellationToken)
    {
        var agentId = session.AgentId;
        var (type, correlationId) = Peek(frame);

        // Registra agente, tipo e motivo; nunca o corpo recebido.
        LogRefused(agentId, type ?? "(desconhecido)", reason);

        // O hello é a primeira coisa que o agente diz: se foi recusado (versão do protocolo ou forma), o PC fica "ligado e mudo" e
        // o dono precisa ver isso. Só o motivo fixo vai para o banco, nunca o corpo recebido.
        if (string.Equals(type, AgentMessageTypes.AgentHelloV1, StringComparison.Ordinal))
        {
            await RecordHelloRefusedAsync(agentId, cancellationToken);
        }

        if (correlationId is { } correlation)
        {
            await ReplyInvalidAsync(session, correlation, cancellationToken);
        }

        var settings = options.Value;
        var now = time.GetUtcNow();
        while (refusals.Count > 0 && refusals.Peek() <= now - settings.RefusalWindow)
        {
            refusals.Dequeue();
        }

        refusals.Enqueue(now);
        if (refusals.Count <= settings.RefusalLimit)
        {
            return true;
        }

        LogTooManyRefusals(agentId);
        return false;
    }

    private async Task ReplyInvalidAsync(IAgentSession session, Guid correlationId, CancellationToken cancellationToken)
    {
        var body = new JsonObject
        {
            ["ok"] = false,
            ["error"] = new JsonObject
            {
                ["code"] = AgentErrors.InvalidMessageCode,
                ["message"] = InvalidMessageText,
            },
        };

        var reply = factory.Create(
            AgentMessageTypes.CommandResultV1, session.AgentId, correlationId, JsonSerializer.SerializeToElement(body));
        if (reply.IsSuccess)
        {
            await session.SendAsync(reply.Value.Json, cancellationToken);
        }
    }
}
