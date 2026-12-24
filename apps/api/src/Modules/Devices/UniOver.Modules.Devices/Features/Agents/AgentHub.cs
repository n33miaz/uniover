using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Beacons;
using UniOver.Modules.Devices.Features.Diagnostics;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Ports;
using UniOver.SharedKernel;
using UniOver.SharedKernel.Diagnostics;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>
/// O núcleo do transporte: recebe uma sessão já autenticada (de qualquer adaptador) e a conduz até o fim. Registra a
/// presença, faz valer um dono da conexão por agente, e valida <b>cada</b> mensagem contra o contrato antes de
/// qualquer efeito (inclusive o de anotar que o agente falou). Não conhece WebSocket, MQTT nem HTTP.
/// </summary>
internal sealed partial class AgentHub(
    AgentEnvelopeValidator validator,
    OutboundEnvelopeFactory factory,
    AgentConnections connections,
    AgentPresencePersistence persistedPresence,
    IReplyCorrelator correlator,
    IAgentLogReports logReports,
    IServiceScopeFactory scopes,
    IOptions<DevicesTransportOptions> options,
    TimeProvider time,
    ILogger<AgentHub> logger,
    bool handoverEnabled = true,
    AgentHealth? agentHealth = null,
    AgentParity? agentParity = null)
{
    private const string InvalidMessageText = "A mensagem não cumpre o contrato.";
    private const string KeepAliveCapability = "transport.keepalive.v1";
    private const string RestartCapability = "transport.restart.v1";
    private const string SwapCapability = "transport.swap.v1";
    private const string AgentKeepAliveType = "agent.keepalive.v1";
    private const string ApiKeepAliveType = "api.keepalive.v1";

    /// <summary>O id opaco deste processo: vai no <c>api.restart.v1</c> e volta no <c>swapFrom</c> de quem ainda alcançou a instância que sai.</summary>
    public string InstanceId { get; } = Guid.NewGuid().ToString("N");

    // A saúde de cada agente, só em memória; sem ela (montagens de teste do hub sozinho) nada é medido.
    private readonly AgentHealth? health = agentHealth;

    // Os números da paridade (o atraso do laço chega no batimento), só em memória; sem eles nada é medido.
    private readonly AgentParity? parity = agentParity;

    public async Task RunSessionAsync(IAgentSession session, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(session);

        var agentId = session.AgentId;
        var closeReason = AgentCloseReason.Normal;

        // A API está parando: uma sessão nova seria derrubada em seguida. Quem chega agora (o agente que acabou de receber o
        // 4411 e ainda alcançou esta instância) é mandado de volta com o código de sempre e reconecta na instância nova.
        if (connections.IsDraining)
        {
            await CloseQuietlyAsync(session, AgentCloseReason.Shutdown);
            await session.DisposeAsync();
            return;
        }

        // Passagem sem queda: a conexão candidata (a da rota própria dela) fica FORA do roteamento até o primeiro quadro, que tem de
        // ser um hello válido de passagem (handover true e instanceId). Qualquer outra coisa (a queda, o silêncio, outro quadro, um
        // hello comum ou com handover falso) descarta a candidata e a antiga segue como a atual, sem fechamento algum: a antiga
        // nunca sai por causa de uma candidata que não deu certo. Só a conexão da rota comum substitui a anterior na hora.
        byte[]? firstFrame = null;
        var handover = false;
        Admission admitted = default;
        if (session.IsHandoverCandidate)
        {
            var admission = await AdmitCandidateAsync(session, cancellationToken);
            if (admission.Frame is null)
            {
                // Alcançar a instância que sai é o esperado até o tráfego trocar, e o agente tenta de novo em menos de um segundo.
                LogCandidateDropped(
                    admission.Reason == AgentCloseReason.Shutdown ? LogLevel.Debug : LogLevel.Warning, agentId, admission.Reason);
                await CloseQuietlyAsync(session, admission.Reason);
                await session.DisposeAsync();
                return;
            }

            firstFrame = admission.Frame;
            handover = true;
            admitted = admission;
        }

        var connectedAt = time.GetUtcNow();
        IAgentSession? previous;
        var previousUnderstandsHandover = false;
        try
        {
            previous = connections.Attach(session, connectedAt, handover, out previousUnderstandsHandover);
            // Sessão nova, medição nova: o que a anterior deixou (mudo, lento) não vale para esta.
            health?.Reset(agentId);
        }
        catch (AgentSessionRevokedException)
        {
            // Um handshake validado antes da revogação não pode reabrir a presença depois dela.
            await CloseQuietlyAsync(session, AgentCloseReason.Revoked);
            await session.DisposeAsync();
            return;
        }
        if (handover)
        {
            // A confirmação é a PRIMEIRA coisa que a nova recebe: é por ela que o agente deixa de ser candidato. Enquanto não a
            // recebe, toda reconexão dele se apresenta de novo como candidata e nunca substitui ninguém por engano.
            await SendHandoverAcceptedAsync(session, admitted, cancellationToken);
        }

        // Voltou: o resultado de um comando que ficou esperando na queda ainda pode chegar por esta sessão.
        correlator.Release(agentId);
        await persistedPresence.RecordConnectedAsync(agentId, connectedAt, cancellationToken);
        using var heartbeatStop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var helloAccepted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var heartbeat = SendKeepAlivesAsync(session, helloAccepted.Task, heartbeatStop.Token);
        LogConnected(agentId);
        Task? closingPrevious = null;

        try
        {
            if (previous is not null)
            {
                // Um dono da conexão por agente, e a troca já aconteceu (atômica, no Attach): a antiga sai com "handover" se a
                // nova entrou por uma passagem válida E ela declarou entender o 4410 (ela encerra sem reconectar); senão sai como
                // "replaced" (espera antes de voltar), que qualquer versão entende.
                if (handover && previousUnderstandsHandover)
                {
                    LogHandover(agentId);
                    // Sem segurar a leitura da nova: a antiga termina o que tinha em curso e só então é fechada.
                    closingPrevious = CloseAfterItsRepliesAsync(previous, cancellationToken);
                }
                else
                {
                    LogReplaced(agentId);
                    await CloseQuietlyAsync(previous, AgentCloseReason.Replaced);
                }
            }

            var refusals = new Queue<DateTimeOffset>();
            while (true)
            {
                var frame = firstFrame ?? await session.ReceiveAsync(cancellationToken);
                firstFrame = null;
                if (frame is null)
                {
                    break;
                }

                var accepted = await ProcessAsync(session, frame, refusals, helloAccepted, cancellationToken);
                if (!accepted)
                {
                    closeReason = AgentCloseReason.PolicyViolation;
                    break;
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            closeReason = AgentCloseReason.Shutdown;
        }
        catch (OperationCanceledException)
        {
            // O transporte pode cancelar uma leitura quando o proxy corta o socket. Não é falha interna da sessão.
            closeReason = AgentCloseReason.Normal;
        }
        catch (Exception ex)
        {
            closeReason = AgentCloseReason.InternalError;
            LogSessionFailed(agentId, ErrorDetail.Stack(ex));
        }
        finally
        {
            await heartbeatStop.CancelAsync();
            await AwaitKeepAliveAsync(heartbeat);
            if (closingPrevious is not null)
            {
                await closingPrevious;
            }

            // Só a dona da conexão derruba a presença; quem foi substituída sai sem mexer (ver AgentConnections).
            var disconnectedAt = time.GetUtcNow();
            if (connections.Detach(session, disconnectedAt))
            {
                health?.Forget(agentId);
                // Agente que costuma voltar em segundos (graça de presença): os comandos já enviados esperam a volta por um prazo
                // curto em vez de falhar na hora. Revogado, ou sem graça, não volta: falham já.
                if (connections.IsInGrace(agentId))
                {
                    correlator.Hold(agentId, session);
                }
                else
                {
                    correlator.FailAll(agentId);
                }

                await persistedPresence.RecordDisconnectedAsync(agentId, disconnectedAt, CancellationToken.None);
            }

            LogDisconnected(agentId, closeReason);
            await CloseQuietlyAsync(session, closeReason);
            await session.DisposeAsync();
        }
    }

    /// <summary>
    /// Chamado no <c>ApplicationStopping</c> (SIGTERM da troca de instância): as sessões que declararam
    /// <c>transport.restart.v1</c> são fechadas com o 4411 "reconecte agora", depois de esperar (por pouco) os comandos em curso
    /// terminarem, porque o resultado de um comando só chega pela conexão que o enviou. Quem não declarou a capacidade segue
    /// como sempre: recebe o 1012 quando o serviço de fato parar. Daqui em diante a instância recusa sessões novas.
    /// </summary>
    public async Task NotifyServerRestartAsync(CancellationToken cancellationToken)
    {
        var sessions = connections.BeginDraining();

        // O último sinal de quem está conectado a esta instância vai ao banco (ele não é renovado por batimento). Vale para todos,
        // tenham ou não o 4411: quem assume o agente não pode ver um sinal de dias atrás e abrir uma queda. Corre junto com o
        // resto (não atrasa o aviso aos agentes) e é esperado no fim.
        var seenAt = time.GetUtcNow();
        var stamping = Task.Run(() => Task.WhenAll(
            sessions.Select(session => persistedPresence.RecordSeenAsync(session.AgentId, seenAt, CancellationToken.None))),
            CancellationToken.None);

        var wait = options.Value.DrainWait;
        if (wait > TimeSpan.Zero && !await WaitForPendingRepliesAsync(wait, cancellationToken))
        {
            LogDrainTimedOut();
        }

        var closing = new List<Task>();
        foreach (var session in sessions)
        {
            if (connections.Supports(session, RestartCapability))
            {
                closing.Add(CloseQuietlyAsync(session, AgentCloseReason.ServerRestart));
            }
        }

        closing.Add(stamping);
        await Task.WhenAll(closing);
    }

    /// <summary>
    /// Outra instância já está no ar e esta vai sair: manda <c>api.restart.v1</c> a cada agente que declarou
    /// <c>transport.swap.v1</c>, para ele abrir a conexão na nova antes de largar a daqui. Nada é fechado, e repetir o aviso não
    /// faz mal: quem já está trocando o ignora. Devolve quantos o receberam.
    /// </summary>
    public async Task<int> NotifySwapAsync(CancellationToken cancellationToken)
    {
        var body = JsonSerializer.SerializeToElement(new JsonObject { ["serverInstance"] = InstanceId });
        var told = 0;
        foreach (var session in connections.Declaring(SwapCapability))
        {
            var notice = factory.Create(AgentMessageTypes.ApiRestartV1, session.AgentId, correlationId: null, body);
            if (notice.IsFailure || !await session.SendAsync(notice.Value.Json, cancellationToken))
            {
                continue;
            }

            // O agente vai falar pela conexão nova, e o silêncio desta não é PC parado: só o próximo hello volta a medir. Quem já
            // estava mudo segue mudo, para o comando dele continuar falhando na hora.
            if (health?.IsUnresponsive(session.AgentId) == false)
            {
                health.Reset(session.AgentId);
            }

            told++;
        }

        LogSwapNotified(told);
        return told;
    }

    /// <summary>
    /// Fecha com 4410 a sessão que a passagem tirou do lugar, depois de esperar (até <see cref="DevicesTransportOptions.DrainWait"/>)
    /// os comandos que ela recebeu terminarem: o resultado só chega pela conexão que o recebeu, e fechá-la já o perderia.
    /// </summary>
    private async Task CloseAfterItsRepliesAsync(IAgentSession previous, CancellationToken cancellationToken)
    {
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

    private async Task<bool> WaitForPendingRepliesAsync(TimeSpan wait, CancellationToken cancellationToken)
    {
        try
        {
            return await correlator.WaitForIdleAsync(wait, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            // O desligamento passou da paciência do host: segue direto para avisar os agentes.
            return false;
        }
    }

    /// <summary>Devolve <c>false</c> quando a sessão deve ser fechada por insistência em mensagens recusadas.</summary>
    private async Task<bool> ProcessAsync(
        IAgentSession session, byte[] frame, Queue<DateTimeOffset> refusals, TaskCompletionSource helloAccepted,
        CancellationToken cancellationToken)
    {
        var agentId = session.AgentId;

        // Primeiro o contrato, antes de qualquer efeito: nada do que o agente mandou é tratado sem passar por aqui.
        var validation = validator.Validate(frame);
        if (validation.IsFailure)
        {
            return await RefuseAsync(session, frame, validation.Error.Code, refusals, cancellationToken);
        }

        var envelope = validation.Value;
        if (!AgentMessageDirections.FromAgent.Contains(envelope.Type))
        {
            return await RefuseAsync(session, frame, "wrong_direction", refusals, cancellationToken);
        }

        // Impede o agente de se passar por outro (o slug vem do token, não do que ele escreve).
        if (!string.Equals(envelope.Source, $"agent:{agentId}", StringComparison.Ordinal))
        {
            return await RefuseAsync(session, frame, "source_mismatch", refusals, cancellationToken);
        }

        if (!string.Equals(envelope.Target, OutboundEnvelopeFactory.ApiEndpoint, StringComparison.Ordinal))
        {
            return await RefuseAsync(session, frame, "target_mismatch", refusals, cancellationToken);
        }

        var now = time.GetUtcNow();
        var isCurrent = connections.IsCurrent(session);
        if (!isCurrent && envelope.Type == AgentMessageTypes.CommandResultV1 && connections.IsHandedOver(session)
            && !connections.IsRevoked(agentId))
        {
            // A sessão que uma passagem tirou do lugar ainda termina o que tinha em curso: o resultado de um comando que ela
            // recebeu antes da troca chega por ela, e o correlator só o entrega a quem esperava por esse comando.
            CompleteRequest(agentId, envelope);
            return true;
        }

        if (!isCurrent)
        {
            // A sessão substituída ou revogada não pode entregar respostas nem disparar tratadores. A revogada fecha por
            // política; a substituída (que ainda espera o fechamento ou o aperto de mão dele) só tem o quadro descartado:
            // fechá-la como queda comum faria o agente antigo reconectar e tirar a nova do lugar.
            return !connections.IsRevoked(agentId);
        }

        // O sinal de vida fica só em memória: "visto agora" de quem está conectado vem daqui, e o banco (que dorme sem
        // consulta) só recebe o último sinal ao conectar, ao desconectar e quando o hello traz algo novo.
        connections.Touch(session, now);
        health?.OnFrame(agentId);

        switch (envelope.Type)
        {
            case AgentMessageTypes.AgentHelloV1:
            {
                var version = envelope.Body.GetProperty("agentVersion").GetString()!;
                var capabilities = envelope.Body.GetProperty("capabilities").EnumerateArray()
                    .Select(c => c.GetString()!)
                    .ToArray();
                var host = ReadHost(envelope.Body, now);
                var update = envelope.Body.TryGetProperty("update", out var updateElement)
                    ? ReadUpdate(updateElement)
                    : null;
                connections.RecordHello(
                    session,
                    version,
                    capabilities,
                    now,
                    host,
                    update);
                health?.Watch(agentId, capabilities.Contains(KeepAliveCapability, StringComparer.Ordinal));
                if (isCurrent)
                {
                    await persistedPresence.RecordHelloAsync(agentId, version, host, update, now, cancellationToken);
                    if (envelope.Body.TryGetProperty("wakeMac", out var wakeMac) && wakeMac.GetString() is { } address)
                    {
                        await persistedPresence.RecordWakeAddressAsync(agentId, address, cancellationToken);
                    }

                    await ClearHelloRefusalAsync(agentId, cancellationToken);
                }

                // Com o hello aceito a capacidade é conhecida: o primeiro batimento da API pode sair já.
                helloAccepted.TrySetResult();

                break;
            }

            case AgentMessageTypes.AgentUpdateStatusV1:
            {
                var status = ReadUpdate(envelope.Body);
                connections.RecordUpdate(session, status, now);
                if (isCurrent)
                {
                    await persistedPresence.RecordUpdateAsync(agentId, status, now, cancellationToken);
                }

                break;
            }

            case AgentMessageTypes.AgentDiagnosticsV1:
                await RecordDiagnosticsAsync(agentId, envelope, cancellationToken);
                break;

            case AgentMessageTypes.AgentLogsV1:
                CompleteLogs(agentId, envelope);
                break;

            case AgentKeepAliveType:
                // A paridade lê o atraso do laço do mesmo lugar que a saúde: o batimento guardado (o de uma sessão
                // substituída não é guardado nem contado).
                if (connections.RecordKeepalive(session, ReadLoopLag(envelope.Body), now)?.LoopLagMs is { } loopLag)
                {
                    parity?.OnLoopLag(agentId, loopLag);
                }

                break;

            case AgentMessageTypes.CommandResultV1:
                CompleteRequest(agentId, envelope);
                break;

            default:
                await DispatchAsync(agentId, envelope, cancellationToken);
                break;
        }

        return true;
    }

    /// <summary>O atraso do laço do agente no batimento (opcional; o contrato já o limitou). Nunca lança: o que não for inteiro é nulo.</summary>
    internal static int? ReadLoopLag(JsonElement body) =>
        body.ValueKind == JsonValueKind.Object
        && body.TryGetProperty("loopLagMs", out var lag)
        && lag.ValueKind == JsonValueKind.Number
        && lag.TryGetInt32(out var ms)
            ? ms
            : null;

    /// <summary>
    /// Os campos opcionais do <c>hello</c> que a tela do administrador mostra; já passaram pelo contrato (tamanho e forma).
    /// <c>uptimeSeconds</c> vira "ligado desde" pelo relógio da API (<paramref name="receivedAt"/>, sem os milissegundos).
    /// </summary>
    internal static AgentHostInfo? ReadHost(JsonElement body, DateTimeOffset receivedAt)
    {
        var os = body.TryGetProperty("os", out var osElement) ? osElement.GetString() : null;
        string? kind = null;
        string? host = null;
        if (body.TryGetProperty("tv", out var tv) && tv.ValueKind == JsonValueKind.Object)
        {
            kind = tv.GetProperty("kind").GetString();
            host = tv.GetProperty("host").GetString();
        }

        PcMouseInfo? mouse = null;
        if (body.TryGetProperty("pcMouse", out var pcMouse) && pcMouse.ValueKind == JsonValueKind.Object)
        {
            mouse = new PcMouseInfo(pcMouse.GetProperty("acceleration").GetBoolean(), pcMouse.GetProperty("speed").GetInt32());
        }

        DateTimeOffset? bootedAt = null;
        if (body.TryGetProperty("uptimeSeconds", out var uptime) && uptime.ValueKind == JsonValueKind.Number && uptime.TryGetInt64(out var seconds))
        {
            var whole = receivedAt.AddTicks(-(receivedAt.Ticks % TimeSpan.TicksPerSecond));
            bootedAt = whole.AddSeconds(-seconds);
        }

        return os is null && kind is null && mouse is null && bootedAt is null ? null : new AgentHostInfo(os, kind, host, mouse, bootedAt);
    }

    /// <summary>O estado da auto-atualização (<c>update</c> do <c>hello</c> ou corpo de <c>agent.update.status.v1</c>); já passou pelo contrato.</summary>
    private static AgentUpdateInfo ReadUpdate(JsonElement body)
    {
        string? Text(string name) => body.TryGetProperty(name, out var value) ? value.GetString() : null;
        DateTimeOffset? Time(string name) => body.TryGetProperty(name, out var value) ? value.GetDateTimeOffset() : null;

        return new AgentUpdateInfo(
            body.GetProperty("outcome").GetString()!,
            Text("installedSha"),
            Time("installedAt"),
            Text("latestSha"),
            Time("checkedAt"),
            Time("nextCheckAt"),
            Text("reason"),
            Text("blockedSha"),
            Text("previousSha"),
            body.TryGetProperty("rolledBack", out var rolledBack) && rolledBack.GetBoolean());
    }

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

    /// <summary>
    /// Batimento da API para o agente. O primeiro sai assim que o <c>hello</c> é aceito (é por ele que o agente estima o relógio
    /// da API, e esperar um período inteiro o deixaria sem referência); depois, um a cada <c>ApplicationKeepAliveSeconds</c>.
    /// Agente que nunca diz o <c>hello</c> cai no ritmo de antes: o primeiro só depois de um período.
    /// </summary>
    private async Task SendKeepAlivesAsync(IAgentSession session, Task helloAccepted, CancellationToken cancellationToken)
    {
        try
        {
            using (var firstWait = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken))
            {
                var period = Task.Delay(options.Value.ApplicationKeepAlive, time, firstWait.Token);
                await Task.WhenAny(helloAccepted, period);
                await firstWait.CancelAsync();
            }

            // A sessão acabou enquanto esperava (cancelar o token também libera o WhenAny): não há o que enviar.
            if (cancellationToken.IsCancellationRequested)
            {
                return;
            }

            while (true)
            {
                if (connections.Supports(session, KeepAliveCapability))
                {
                    var heartbeat = factory.Create(
                        ApiKeepAliveType, session.AgentId, correlationId: null,
                        JsonSerializer.SerializeToElement(new JsonObject()));
                    if (heartbeat.IsFailure || !await session.SendAsync(heartbeat.Value.Json, cancellationToken))
                    {
                        return;
                    }
                }

                await Task.Delay(options.Value.ApplicationKeepAlive, time, cancellationToken);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // Encerramento normal da sessão.
        }
        catch (Exception ex)
        {
            // Um batimento nunca derruba a sessão nem vira fechamento 1011.
            LogKeepAliveFailed(session.AgentId, ex.GetType().Name);
        }
    }

    private static async Task AwaitKeepAliveAsync(Task heartbeat)
    {
        try
        {
            await heartbeat;
        }
        catch (OperationCanceledException)
        {
            // O cancelamento já foi pedido no encerramento da sessão.
        }
    }

    /// <summary>
    /// Leitura tolerante só para responder e registrar: o tipo (só se tem a forma de um tipo, para não injetar texto
    /// do agente no log) e o <c>correlationId</c> (só se for um UUID bem formado).
    /// </summary>
    private static (string? Type, Guid? CorrelationId) Peek(byte[] frame)
    {
        try
        {
            using var document = JsonDocument.Parse(frame);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return (null, null);
            }

            string? type = null;
            if (root.TryGetProperty("type", out var typeElement)
                && typeElement.ValueKind == JsonValueKind.String
                && typeElement.GetString() is { Length: <= 64 } candidate
                && TypePattern().IsMatch(candidate))
            {
                type = candidate;
            }

            Guid? correlation = null;
            if (root.TryGetProperty("correlationId", out var correlationElement)
                && correlationElement.ValueKind == JsonValueKind.String
                && Guid.TryParse(correlationElement.GetString(), out var parsed))
            {
                correlation = parsed;
            }

            return (type, correlation);
        }
        catch (JsonException)
        {
            return (null, null);
        }
    }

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

    /// <summary>A confirmação da promoção, só para a candidata que a pediu: leva o <c>instanceId</c> e responde ao id do hello.</summary>
    private async Task SendHandoverAcceptedAsync(IAgentSession session, Admission admission, CancellationToken cancellationToken)
    {
        var body = new JsonObject { ["instanceId"] = admission.InstanceId.ToString() };
        var ack = factory.Create(
            AgentMessageTypes.AgentHandoverAcceptedV1, session.AgentId, admission.HelloId, JsonSerializer.SerializeToElement(body));
        if (ack.IsFailure || !await session.SendAsync(ack.Value.Json, cancellationToken))
        {
            LogHandoverAckNotSent(session.AgentId);
        }
    }

    private async Task CloseQuietlyAsync(IAgentSession session, AgentCloseReason reason)
    {
        try
        {
            await session.CloseAsync(reason, CancellationToken.None);
        }
        catch (Exception ex)
        {
            LogCloseFailed(session.AgentId, ex.GetType().Name);
        }
    }

    [GeneratedRegex("^[a-z]+([.][a-z]+)+[.]v[0-9]+$", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex TypePattern();

    [LoggerMessage(Level = LogLevel.Information, Message = "Agente {AgentId} conectado.")]
    private partial void LogConnected(string agentId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Agente {AgentId} desconectado ({Reason}).")]
    private partial void LogDisconnected(string agentId, AgentCloseReason reason);

    [LoggerMessage(Level = LogLevel.Information, Message = "Agente {AgentId} reconectou: a conexão anterior foi substituída.")]
    private partial void LogReplaced(string agentId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Desligamento: ainda havia comandos esperando resposta; os agentes foram avisados mesmo assim.")]
    private partial void LogDrainTimedOut();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não consegui enviar a confirmação da passagem ao agente {AgentId}; ele segue candidato e se reapresenta ao reconectar.")]
    private partial void LogHandoverAckNotSent(string agentId);

    [LoggerMessage(Level = LogLevel.Information, Message = "Troca de instância: {Count} agente(s) avisado(s) para conectar na nova.")]
    private partial void LogSwapNotified(int count);

    [LoggerMessage(Message = "Candidata à passagem do agente {AgentId} descartada ({Reason}); a conexão anterior segue como a atual.")]
    private partial void LogCandidateDropped(LogLevel level, string agentId, AgentCloseReason reason);

    [LoggerMessage(Level = LogLevel.Information, Message = "Agente {AgentId}: uma versão nova assumiu a conexão (passagem), a anterior encerra sem reconectar.")]
    private partial void LogHandover(string agentId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Mensagem do agente {AgentId} recusada: tipo {Type}, motivo {Reason}.")]
    private partial void LogRefused(string agentId, string type, string reason);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Agente {AgentId} fechado por recusas demais em pouco tempo.")]
    private partial void LogTooManyRefusals(string agentId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Resposta {CommandId} do agente {AgentId} descartada: ninguém espera por ela (tardia, repetida ou de outro agente).")]
    private partial void LogReplyDiscarded(string agentId, Guid commandId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Registro do agente {AgentId} descartado: ninguém espera por ele (tardio, repetido ou de outro agente).")]
    private partial void LogLogsDiscarded(string agentId);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Mensagem {Type} do agente {AgentId} descartada: nenhum tratador registrado.")]
    private partial void LogUnhandled(string agentId, string type);

    // Nos três abaixo só o tipo do erro: o tratador pode ter falhado no banco, e a mensagem do driver cita servidor e conexão.
    [LoggerMessage(Level = LogLevel.Error, Message = "Tratador falhou ao processar {Type} do agente {AgentId} ({Error}).")]
    private partial void LogHandlerFailed(string agentId, string type, string error);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível gravar os diagnósticos do agente {AgentId} ({ErrorType}).")]
    private partial void LogDiagnosticsFailed(string agentId, string errorType);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível anotar a recusa do hello do agente {AgentId} ({ErrorType}).")]
    private partial void LogHelloRefusalNotRecorded(string agentId, string errorType);

    [LoggerMessage(Level = LogLevel.Error, Message = "Falha ao conduzir a sessão do agente {AgentId} ({Error}).")]
    private partial void LogSessionFailed(string agentId, string error);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Falha ao fechar a sessão do agente {AgentId} ({ErrorType}).")]
    private partial void LogCloseFailed(string agentId, string errorType);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Batimento da sessão do agente {AgentId} interrompido ({ErrorType}).")]
    private partial void LogKeepAliveFailed(string agentId, string errorType);
}
