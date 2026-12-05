using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Cleanup;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// Assina a presença do Devices: quando o agente que controla a TV conecta ou cai, a tela é avisada na hora, sem
/// leitura nem comando e sem escrita no banco. Roda dentro da conexão do agente, então só atualiza memória e enfileira:
/// a tarefa abre um escopo curto, encontra a TV daquele agente e escolhe só o fluxo dela, sem segurar a conexão.
/// </summary>
internal sealed partial class TvPresenceListener(
    ITvAgentResolver agents,
    ITvStateStore state,
    ITvStreamPublisher stream,
    ILogger<TvPresenceListener> logger,
    IServiceScopeFactory? scopes = null,
    TvLinkWatcher? watcher = null)
    : IAgentPresenceListener
{
    private readonly object _gate = new();
    private readonly Dictionary<string, Task> _pending = new(StringComparer.Ordinal);
    private readonly HashSet<string> _cleanupInFlight = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Guid?> _cleanupRedeliver = new(StringComparer.Ordinal);

    internal bool IsCleanupInFlight(string agentSlug)
    {
        lock (_gate)
        {
            return _cleanupInFlight.Contains(agentSlug);
        }
    }

    public void OnPresenceChanged(AgentPresenceInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);

        if (info.Connected && scopes is not null
            && (info.Capabilities.Contains(CleanupSettingsPublisher.Capability, StringComparer.Ordinal)
                || info.Capabilities.Contains(CleanupSettingsPublisher.MaintenanceCapability, StringComparer.Ordinal)))
        {
            ScheduleCleanupDelivery(info.AgentId, info.SessionId);
        }

        if (scopes is null && agents.TryGetLast(out var binding))
        {
            Apply(Guid.Empty, binding.AgentSlug!, info);
            return;
        }

        // A presença chega no escopo da conexão do agente, mas a tabela de TVs decide para qual fluxo SSE o aviso vai.
        // A leitura breve em um escopo próprio mantém o listener singleton sem capturar o DbContext da conexão.
        lock (_gate)
        {
            _pending.TryGetValue(info.AgentId, out var previous);
            // A consulta à TV é assíncrona: uma queda não pode terminar depois da reconexão e sobrescrever o estado novo.
            _pending[info.AgentId] = ApplyInOrderAsync(previous ?? Task.CompletedTask, info);
        }
    }

    private async Task ApplyInOrderAsync(Task previous, AgentPresenceInfo info)
    {
        await previous;
        await ApplyAfterReadAsync(info);
    }

    private void ScheduleCleanupDelivery(string agentSlug, Guid? sessionId)
    {
        bool start;
        lock (_gate)
        {
            start = _cleanupInFlight.Add(agentSlug);
            if (!start)
            {
                // Anúncios repetidos (como vários hellos seguidos) viram no máximo uma reentrega após a atual.
                // Vale a sessão do anúncio mais recente: é a ela que uma falha da reentrega pertence.
                _cleanupRedeliver[agentSlug] = sessionId;
            }
        }

        if (start)
        {
            _ = RunCleanupDeliveriesAsync(agentSlug, sessionId);
        }
    }

    private async Task RunCleanupDeliveriesAsync(string agentSlug, Guid? sessionId)
    {
        while (true)
        {
            await PublishCleanupSettingsAsync(agentSlug, sessionId);

            lock (_gate)
            {
                if (!_cleanupRedeliver.Remove(agentSlug, out sessionId))
                {
                    _cleanupInFlight.Remove(agentSlug);
                    return;
                }
            }
        }
    }

    private async Task PublishCleanupSettingsAsync(string agentSlug, Guid? sessionId)
    {
        try
        {
            // Resolvido na hora, e não no construtor: o publicador chega ao transporte do Devices, que por sua vez
            // recebe este ouvinte, e um construtor assim fecharia um ciclo de dependências.
            await using var scope = scopes!.CreateAsyncScope();
            if (scope.ServiceProvider.GetService<ITvCleanupSettingsPublisher>() is { } publisher)
                await publisher.PublishAsync(agentSlug);
        }
#pragma warning disable CA1031 // Presença não pode cair por configuração: a falha é registrada e a próxima repetição do hello tenta de novo.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogCleanupDeliveryFailed(sessionId, ex.GetType().Name);
        }
    }

    private async Task ApplyAfterReadAsync(AgentPresenceInfo info)
    {
        try
        {
            if (scopes is not null)
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<TvDbContext>();
                var tv = await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.AgentSlug == info.AgentId);
                if (tv is not null)
                {
                    Apply(tv.Id, tv.AgentSlug, info);
                    return;
                }
            }

            var binding = await agents.ResolveAsync(CancellationToken.None);
            if (binding.IsConfigured)
            {
                Apply(Guid.Empty, binding.AgentSlug!, info);
            }
        }
#pragma warning disable CA1031 // Fora da conexão do agente ninguém trata o erro: um aviso perdido não pode derrubar o processo.
        catch (Exception ex)
#pragma warning restore CA1031
        {
            LogResolveFailed(ex.GetType().Name);
        }
    }

    private void Apply(Guid tvId, string agentSlug, AgentPresenceInfo info)
    {
        if (!string.Equals(agentSlug, info.AgentId, StringComparison.Ordinal))
        {
            return;
        }

        // Uma conexão recém-aberta (o hello ainda não chegou) avisa a tela mesmo sem mudança: durante a graça de presença a
        // tela nunca viu a queda, mas um comando que falhou na janela pode tê-la marcado fora do ar por conta própria, e é
        // este aviso que a corrige.
        var justConnected = info.Connected && info.AgentVersion is null;
        var changed = state.NoteOnline(info.AgentId, info.Connected) || justConnected;
        var view = TvState.From(state.Last(info.AgentId), info.Connected, offlineSince: info.DisconnectedAt ?? info.LastMessageAt, reportFresh: info.Connected);
        if (watcher is null)
        {
            if (changed)
            {
                stream.PublishState(tvId, view);
            }
        }
        else if (changed)
        {
            watcher.Publish(tvId, agentSlug, view);
        }
        else
        {
            watcher.Track(tvId, agentSlug, view);
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "Falha ao entregar a configuração de limpeza da TV (sessão {SessionId}, {ErrorType}).")]
    private partial void LogCleanupDeliveryFailed(Guid? sessionId, string errorType);

    // Só o tipo do erro: a mensagem do driver do banco pode citar o servidor e a conexão.
    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível conferir se a presença de um agente é a da TV ({ErrorType}).")]
    private partial void LogResolveFailed(string errorType);
}
