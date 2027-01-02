using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Commands;

/// <summary>
/// Quem mandou o comando e de onde (o endpoint monta; o handler não toca no <c>HttpContext</c>). <paramref name="Via"/>
/// diz por qual porta a ordem chegou quando não foi o app: a trilha a anota no detalhe (<c>via=siri</c>). <paramref name="OperationId"/>
/// é o código do toque que o app mandou, igual no pedido que o navegador repete sozinho; nulo num app anterior.
/// </summary>
internal sealed record TvCommandOrigin(Guid UserId, ClientInfo Client, string? Via = null, string? OperationId = null)
{
    /// <summary>A ordem veio de um atalho do iPhone (chave dos Atalhos), não de uma sessão do app.</summary>
    public const string ViaSiri = "siri";
}

/// <summary>
/// O caminho comum de todo comando para a TV: escolhe o agente configurado (o salvo no app, ou a variável de reserva) e
/// o tempo limite, entrega, e deixa a linha de auditoria dos comandos que alteram a TV (inclusive quando o agente está fora
/// do ar ou não responde). Falha ao gravar a auditoria nunca impede nem desfaz o comando: vira log de erro. Em produção o
/// <c>ITvCommandAudit</c> que chega aqui é a fila (<see cref="Adapters.QueuedCommandAudit"/>): o comando responde sem esperar o
/// banco e a linha é gravada depois.
/// </summary>
internal sealed partial class TvCommandRunner(
    IOptions<TvModuleOptions> options,
    ITvAgentResolver agents,
    ITvAgentPresence presence,
    ITvCommandSender sender,
    ITvStateStore state,
    ITvCommandAudit audit,
    ITvStreamPublisher stream,
    TimeProvider time,
    ILogger<TvCommandRunner> logger,
    ITvCurrentSelection? selection = null)
{
    public const string NotConfiguredCode = "agent_not_configured";

    /// <summary>Falha de comando com o agente ainda verde (graça de presença): o PC está reconectando.</summary>
    public const string AgentReconnectingCode = "agent_reconnecting";

    /// <param name="command">Um valor de <see cref="TvCommandNames"/>.</param>
    /// <param name="detail">A tecla ou o pacote; do texto digitado, nunca o conteúdo.</param>
    /// <param name="waitForReply"><c>false</c> envia e segue (o <c>wake</c> não espera resposta).</param>
    /// <param name="replyTimeout">
    /// Tempo próprio de espera (a limpeza leva vários segundos); sem ele vale o padrão do módulo, que depende de a
    /// sessão com a TV estar dormindo ou não.
    /// </param>
    /// <param name="auditCommand">
    /// <c>false</c> omite avisos técnicos e partes do transporte da foto do TV Livre. A ação concluída pode ser registrada
    /// com <see cref="RecordAsync(TvCommandOrigin, string, string?, TvSendOutcome, string?)"/>.
    /// </param>
    /// <param name="parkedOn">
    /// For a TV without a PC, the one that left it for another TV and that carries this command out for it. Who calls checked that the
    /// account still has that PC and that the message names the TV. Null: the PC of the TV.
    /// </param>
    public async Task<TvSendOutcome> RunAsync(
        TvCommandOrigin origin,
        string command,
        string? detail,
        TvMessage message,
        bool waitForReply,
        CancellationToken cancellationToken,
        TimeSpan? replyTimeout = null,
        bool auditCommand = true,
        string? parkedOn = null)
    {
        ArgumentNullException.ThrowIfNull(origin);
        ArgumentNullException.ThrowIfNull(message);

        if (TvMessages.IsOneTouch(message.Type))
        {
            message = message with { OperationId = origin.OperationId };
        }

        var settings = options.Value;
        var target = await ResolveTargetAsync(cancellationToken);
        var agentId = parkedOn ?? target.AgentSlug;

        TvSendOutcome outcome;
        if (string.IsNullOrWhiteSpace(agentId))
        {
            outcome = TvSendOutcome.Failed(TvSendStatus.NotConfigured, NotConfiguredCode);
        }
        // Falha rápida só para quem está fora há mais que a janela de reconexão do gateway: manter a requisição aberta
        // só atrasa o 503 de que a tela precisa. Dentro da janela é a queda curta de sempre (o agente volta em um ou
        // dois segundos), e o gateway espera a sessão voltar para entregar o comando.
        else if (presence.IsOfflineBeyondReconnectGrace(agentId))
        {
            outcome = TvSendOutcome.Failed(TvSendStatus.AgentOffline, AgentErrors.OfflineCode);
        }
        else if (waitForReply)
        {
            outcome = await sender.RequestAsync(
                agentId, message, replyTimeout ?? TimeoutFor(agentId, settings), cancellationToken);
        }
        else
        {
            outcome = await sender.PostAsync(agentId, message, cancellationToken);
        }

        // O PC conectado, mas mudo, segue verde e não está reconectando: o código dele (agent_stalled) passa como veio.
        if (outcome.Status == TvSendStatus.AgentOffline && outcome.ErrorCode != AgentErrors.StalledCode)
        {
            // Ainda verde (dentro da graça de presença): o PC está reconectando, não desligado. Mesmo status, outro código,
            // para a tela dizer "reconectando" em vez de afirmar uma queda que ainda não se confirmou.
            outcome = presence.IsOnline(agentId)
                ? TvSendOutcome.Failed(TvSendStatus.AgentOffline, AgentReconnectingCode, latency: outcome.Latency)
                : outcome;
            if (parkedOn is null)
            {
                // What is known of that PC is about the TV it drives, and would go out as the state of this one.
                AnnounceOffline(target);
            }
        }

        if (auditCommand)
        {
            await RecordAsync(origin, target.Id, agentId, command, detail, outcome);
        }

        return outcome;
    }

    /// <summary>
    /// Deixa a linha de um comando que foi enviado com <c>auditCommand: false</c> (ou que falhou no meio de uma sequência de
    /// mensagens), apontando para a TV e o agente desta requisição.
    /// </summary>
    internal async Task RecordAsync(TvCommandOrigin origin, string command, string? detail, TvSendOutcome outcome, string? parkedOn = null)
    {
        ArgumentNullException.ThrowIfNull(origin);
        ArgumentNullException.ThrowIfNull(outcome);

        var target = await ResolveTargetAsync(CancellationToken.None);
        await RecordAsync(origin, target.Id, parkedOn ?? target.AgentSlug, command, detail, outcome);
    }

    /// <summary>A TV (e o agente) a que o comando desta requisição se destina: a escolhida, ou a de reserva.</summary>
    internal async ValueTask<TvTarget> ResolveTargetAsync(CancellationToken cancellationToken) =>
        selection is not null && selection.TryGet(out var selected)
            ? selected!
            : new TvTarget(Guid.Empty, (await agents.ResolveAsync(cancellationToken)).AgentSlug ?? string.Empty, ConfiguredTv.DefaultName, true);

    // Com a sessão aberta (ou sem leitura nenhuma) a resposta leva centenas de milissegundos. Em qualquer outro estado
    // (dormindo, caída ou ligando) o agente reabre a sessão antes de responder, e isso leva até o tempo de abertura dele:
    // a espera tem de cobri-lo, senão a API desiste de um comando que o agente ainda executa de forma legítima.
    private TimeSpan TimeoutFor(string agentId, TvModuleOptions settings) =>
        state.Last(agentId)?.Connection is TvStateText.ConnectionHibernating
            or TvStateText.ConnectionDisconnected
            or TvStateText.ConnectionWaking
            ? settings.HibernatingTimeout
            : settings.CommandTimeout;

    // A API não recebe aviso quando o agente cai; descobre ao falhar um comando e conta para a tela uma vez só.
    private void AnnounceOffline(TvTarget target)
    {
        var agentId = target.AgentSlug;

        // Dentro da graça de presença o agente ainda conta como conectado: o comando falhou, mas a tela só vê a queda se ela
        // se confirmar (o aviso sai quando a graça acaba). Sem a graça a presença já diz "fora" e o aviso sai na hora.
        if (presence.IsOnline(agentId))
        {
            return;
        }

        if (state.NoteOnline(agentId, false))
        {
            stream.PublishState(target.Id, TvState.From(state.Last(agentId), agentOnline: false, offlineSince: presence.OfflineSince(agentId)));
        }
    }

    private async Task RecordAsync(
        TvCommandOrigin origin, Guid tvId, string agentId, string command, string? detail, TvSendOutcome outcome)
    {
        try
        {
            var entry = CommandAuditEntry.Create(
                origin.UserId,
                string.IsNullOrWhiteSpace(agentId) ? null : agentId,
                command,
                origin.Via is null ? detail : $"{detail} via={origin.Via}".TrimStart(),
                outcome.IsDelivered,
                outcome.IsDelivered ? null : outcome.ErrorCode ?? outcome.Status.ToString(),
                outcome.Status is TvSendStatus.NotConfigured or TvSendStatus.AgentOffline ? null : (int)outcome.Latency.TotalMilliseconds,
                origin.Client,
                time.GetUtcNow(),
                tvId);

            // Sem o token do pedido: se o cliente largou a conexão, o comando já saiu e a trilha precisa existir.
            await audit.RecordAsync(entry, CancellationToken.None);
        }
#pragma warning disable CA1031 // A auditoria não pode derrubar o comando: o erro vai para o log.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogAuditFailed(command, ex.GetType().Name);
        }
    }

    // Só o tipo do erro: a mensagem do driver do banco pode citar o servidor e a conexão.
    [LoggerMessage(Level = LogLevel.Error, Message = "Falha ao gravar a auditoria do comando {Command} ({ErrorType}).")]
    private partial void LogAuditFailed(string command, string errorType);
}
