using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>A saída desta instância: o aviso para reconectar já, no desligamento, e o de trocar para a instância nova.</summary>
internal sealed partial class AgentHub
{
    private const string RestartCapability = "transport.restart.v1";
    private const string SwapCapability = "transport.swap.v1";

    // How often the shutdown looks for the new connection of an agent that was told to move.
    private static readonly TimeSpan SwapPoll = TimeSpan.FromMilliseconds(250);

    /// <summary>
    /// Chamado no <c>ApplicationStopping</c> (SIGTERM da troca de instância): as sessões que declararam
    /// <c>transport.restart.v1</c> são fechadas com o 4411 "reconecte agora", depois de esperar (por pouco) os comandos em curso
    /// terminarem, porque o resultado de um comando só chega pela conexão que o enviou. Quem não declarou a capacidade segue
    /// como sempre: recebe o 1012 quando o serviço de fato parar. Daqui em diante a instância recusa sessões novas.
    /// <para>
    /// Who declared <c>transport.swap.v1</c> is told first (<see cref="NotifySwapAsync"/>) and closed only once its connection on the
    /// new instance is up, or when <see cref="DevicesTransportOptions.SwapWait"/> ends.
    /// </para>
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

        var swapWait = options.Value.SwapWait;
        using var swapDeadline = new CancellationTokenSource(swapWait, time);
        using var swapping = CancellationTokenSource.CreateLinkedTokenSource(swapDeadline.Token, cancellationToken);
        if (swapWait > TimeSpan.Zero)
        {
            await TellToSwapAsync(swapping.Token);
        }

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
                closing.Add(connections.Supports(session, SwapCapability)
                    ? CloseOnceMovedAsync(session, swapping.Token)
                    : CloseQuietlyAsync(session, AgentCloseReason.ServerRestart));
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

    /// <summary>A notice that fails never costs the close that makes every agent reconnect.</summary>
    private async Task TellToSwapAsync(CancellationToken cancellationToken)
    {
        try
        {
            await NotifySwapAsync(cancellationToken);
        }
        catch (Exception ex)
        {
            LogSwapNoticeFailed(ex.GetType().Name);
        }
    }

    /// <summary>Closes the session when its agent is on another instance, or when the wait ends, whichever comes first.</summary>
    private async Task CloseOnceMovedAsync(IAgentSession session, CancellationToken waiting)
    {
        try
        {
            while (connections.IsCurrent(session) && !await connections.HasMovedAsync(session, waiting))
            {
                await Task.Delay(SwapPoll, time, waiting);
            }
        }
        catch (OperationCanceledException)
        {
            // It did not move in time: the close tells it to reconnect at once, as before the notice existed.
        }

        await CloseQuietlyAsync(session, AgentCloseReason.ServerRestart);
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

    [LoggerMessage(Level = LogLevel.Warning, Message = "Desligamento: ainda havia comandos esperando resposta; os agentes foram avisados mesmo assim.")]
    private partial void LogDrainTimedOut();

    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível avisar os agentes da troca de instância ({ErrorType}).")]
    private partial void LogSwapNoticeFailed(string errorType);

    [LoggerMessage(Level = LogLevel.Information, Message = "Troca de instância: {Count} agente(s) avisado(s) para conectar na nova.")]
    private partial void LogSwapNotified(int count);
}
