using System.Text.Json;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcSharing;

namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Guarda a lista de favoritos que o agente anuncia (<c>pc.apps.v1</c>), na ordem em que ele a mandou.</summary>
internal sealed class PcAgentMessageHandler(
    PcAppsStore store,
    PcRtcAnswers answers,
    PcRtcClosures closures,
    PcVolumeStore volume,
    PcDeviceStates deviceStates,
    PcRtcReconciler? reconciler = null,
    PcMediaStates? media = null,
    PcClipboardInbox? clipboard = null,
    PcPowerOutcomeRecorder? powerOutcomes = null,
    IAgentGateway? gateway = null,
    IAgentPresenceReader? presence = null,
    PcMemberShutdowns? shutdowns = null) : IAgentMessageHandler
{
    public IReadOnlyCollection<string> HandledTypes { get; } =
        [AgentMessageTypes.PcAppsV1, AgentMessageTypes.PcRtcAnswerV1, AgentMessageTypes.PcRtcClosedV1, AgentMessageTypes.PcRtcReconcileV1, AgentMessageTypes.PcVolumeStateV1, AgentMessageTypes.PcDeviceStateV1, AgentMessageTypes.PcMediaStateV1, AgentMessageTypes.PcClipboardV1, AgentMessageTypes.PcPowerOutcomeV1];

    /// <summary>
    /// Confirma ao agente o desfecho resolvido, só ao que declarou <see cref="PcMessages.PowerOutcomeAckCapability"/>. Sem entrega (o agente
    /// caiu), ele reenvia na conexão seguinte e a confirmação sai de novo, sem outra linha na auditoria.
    /// </summary>
    private async Task AckPowerOutcomeAsync(string agentSlug, PcPowerNotice outcome, CancellationToken cancellationToken)
    {
        if (gateway is null
            || presence?.Get(agentSlug)?.Capabilities.Contains(PcMessages.PowerOutcomeAckCapability, StringComparer.Ordinal) != true)
        {
            return;
        }

        await gateway.SendAsync(agentSlug, PcMessages.PowerOutcomeAck(outcome.CountdownId, outcome.Outcome), cancellationToken);
    }

    public async Task HandleAsync(InboundMessage message, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(message);

        // O canal direto: a resposta à oferta (o SDP só passa por aqui, nunca é guardado) e o aviso de que ele fechou.
        if (string.Equals(message.Type, AgentMessageTypes.PcRtcAnswerV1, StringComparison.Ordinal))
        {
            answers.Complete(message.AgentId, message.Body.GetProperty("sessionId").GetGuid(), message.Body.GetProperty("sdp").GetString()!);
            return;
        }

        if (string.Equals(message.Type, AgentMessageTypes.PcRtcClosedV1, StringComparison.Ordinal))
        {
            // A soma de teclas e textos da TV só vem de um canal com o escopo da TV (campos opcionais do contrato).
            await closures.AgentClosedAsync(
                message.AgentId,
                message.Body.GetProperty("sessionId").GetGuid(),
                message.Body.TryGetProperty("reason", out var reason) ? reason.GetString() : null,
                message.Body.TryGetProperty("tvKeys", out var keys) ? keys.GetInt32() : null,
                message.Body.TryGetProperty("tvTexts", out var texts) ? texts.GetInt32() : null,
                cancellationToken);
            return;
        }

        // O canal que o agente diz ter aberto ao reconectar: a API o reconstrói e o confere de novo (ver PcRtcReconciler).
        if (string.Equals(message.Type, AgentMessageTypes.PcRtcReconcileV1, StringComparison.Ordinal))
        {
            if (reconciler is not null)
            {
                var claims = message.Body.GetProperty("sessions").EnumerateArray().Select(ClaimOf).ToList();
                await reconciler.ReconcileAsync(message.AgentId, claims, cancellationToken);
            }

            return;
        }

        // A contagem de desligar ou reiniciar não terminou no pedido (o Windows recusou, o agente reiniciou no meio, ou quem está no PC
        // cancelou no aviso): vai à auditoria, com quem pediu se a instância ainda lembra daquela contagem.
        if (string.Equals(message.Type, AgentMessageTypes.PcPowerOutcomeV1, StringComparison.Ordinal))
        {
            if (powerOutcomes is not null)
            {
                var outcome = new PcPowerNotice(
                    message.Body.GetProperty("countdownId").GetGuid(),
                    message.Body.GetProperty("action").GetString()!,
                    message.Body.GetProperty("outcome").GetString()!,
                    message.Body.GetProperty("at").GetDateTimeOffset());
                // Falha ao gravar sobe sem confirmação: o agente guarda o desfecho e o reenvia. O reenvio do que já foi gravado também é
                // confirmado (sem outra linha), senão o agente o reenviaria até desistir.
                await powerOutcomes.RecordAsync(message.AgentId, outcome, cancellationToken);
                if (!PcPowerOutcomeRecorder.IsScheduleState(outcome.Outcome))
                {
                    await AckPowerOutcomeAsync(message.AgentId, outcome, cancellationToken);
                }
                else if (shutdowns is not null)
                {
                    // O que espera no PC pode ser de quem já não tem acesso a ele: o PC estava fora do ar quando o acesso acabou.
                    await shutdowns.ReportedAsync(
                        message.AgentId, outcome.CountdownId, PcPowerOutcomeRecorder.IsWaiting(outcome.Outcome), cancellationToken);
                }
            }

            return;
        }

        // O estado de um aparelho que o dono do PC ainda não aprovou (ou recusou): guardado por pouco tempo, para o movimento do mouse
        // (que o agente descarta sem resposta) receber o 403 também.
        if (string.Equals(message.Type, AgentMessageTypes.PcDeviceStateV1, StringComparison.Ordinal))
        {
            deviceStates.Set(
                message.AgentId,
                message.Body.GetProperty("deviceId").GetString()!,
                message.Body.GetProperty("state").GetString()!);
            return;
        }

        // O volume de agora: nível (0 a 100, o contrato já limitou) e mudo. Só o último fica, e só em memória.
        if (string.Equals(message.Type, AgentMessageTypes.PcVolumeStateV1, StringComparison.Ordinal))
        {
            volume.Set(
                message.AgentId,
                new PcVolumeState(message.Body.GetProperty("level").GetInt32(), message.Body.GetProperty("muted").GetBoolean()));
            return;
        }

        // O que toca agora: só o último fica, só em memória, e o título nunca é registrado.
        if (string.Equals(message.Type, AgentMessageTypes.PcMediaStateV1, StringComparison.Ordinal))
        {
            media?.Set(
                message.AgentId,
                new PcNowPlaying(
                    message.Body.GetProperty("status").GetString()!,
                    message.Body.GetProperty("title").GetString()!,
                    message.Body.GetProperty("artist").GetString()!,
                    message.Body.GetProperty("app").GetString()!,
                    message.Body.GetProperty("at").GetDateTimeOffset()));
            return;
        }

        // O texto da área de transferência, à espera do pedido que o leu (entregue uma vez, nunca registrado). Sem o pedido de origem não há
        // a quem entregar: descartado.
        if (string.Equals(message.Type, AgentMessageTypes.PcClipboardV1, StringComparison.Ordinal))
        {
            if (message.CorrelationId is { } requestId)
            {
                clipboard?.Set(message.AgentId, requestId, message.Body.GetProperty("text").GetString()!);
            }

            return;
        }

        // O gateway já validou a mensagem contra o contrato: os campos existem e têm o tipo certo.
        var apps = message.Body.GetProperty("apps").EnumerateArray()
            .Select(a => new PcApp(a.GetProperty("id").GetString()!, a.GetProperty("label").GetString()!))
            .ToList();
        store.Set(message.AgentId, apps);

        // O agente manda a lista de favoritos a cada conexão: é o sinal de que ele voltou. A revogação que não o alcançou na queda é refeita agora.
        await closures.RetryRevocationsAsync(message.AgentId, cancellationToken);
    }

    /// <summary>A sessão do <c>pc.rtc.reconcile.v1</c>: o gateway já validou o contrato, então os campos obrigatórios existem.</summary>
    internal static PcRtcClaim ClaimOf(JsonElement session) =>
        new(session.GetProperty("sessionId").GetGuid(), session.GetProperty("ticket").GetString()!);
}
