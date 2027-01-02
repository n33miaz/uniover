using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>A graça de presença: a espera entre a sessão sair e a queda ser gravada e anunciada.</summary>
internal sealed partial class AgentConnections
{
    private readonly TimeSpan _grace = options?.Value.PresenceGrace ?? TimeSpan.Zero;
    private readonly Dictionary<string, PendingDrop> _drops = new(StringComparer.Ordinal);

    /// <summary>
    /// O agente foi visto há pouco (<paramref name="lastSeenAt"/>) por outra instância, a anterior ao deploy, e ainda não
    /// reconectou aqui: conta como conectado até <paramref name="lastSeenAt"/> mais a graça, e some se não voltar. Sem isto,
    /// a API recém-subida diria "fora do ar" para todos até cada agente reconectar. Não anuncia a quem já está ouvindo
    /// quando nada mudou, e não faz nada se há sessão aqui ou a graça já passou.
    /// </summary>
    public void ExpectReturn(string agentId, DateTimeOffset lastSeenAt, string? agentVersion)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(agentId);
        if (_grace <= TimeSpan.Zero)
        {
            return;
        }

        var expiresAt = lastSeenAt + _grace;
        lock (_gate)
        {
            if (_revokedAgents.Contains(agentId)
                || _sessions.ContainsKey(agentId)
                || expiresAt <= _time.GetUtcNow()
                || (_drops.TryGetValue(agentId, out var pending) && pending.ExpiresAt >= expiresAt))
            {
                return;
            }

            if (presence.MarkExpectedBack(agentId, lastSeenAt, agentVersion) is { } info)
            {
                Announce(info);
            }

            ScheduleDrop(agentId, lastSeenAt, expiresAt);
        }
    }

    /// <summary>Se o agente está sem sessão mas ainda dentro da graça (a tela o mostra conectado).</summary>
    public bool IsInGrace(string agentId)
    {
        lock (_gate)
        {
            return _drops.ContainsKey(agentId);
        }
    }

    /// <summary>Whether the agent of this session already opened a newer connection on another instance. Asks the database.</summary>
    public async Task<bool> HasMovedAsync(IAgentSession session, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(session);
        return newerConnections is not null
            && presence.Get(session.AgentId)?.ConnectedSince is { } since
            && await newerConnections.HasNewerThanAsync(session.AgentId, since, cancellationToken);
    }

    /// <summary>Quem chama segura o lock. Substitui a espera anterior do agente, se havia.</summary>
    private void ScheduleDrop(
        string agentId, DateTimeOffset disconnectedAt, DateTimeOffset expiresAt, DateTimeOffset? connectedSince = null)
    {
        CancelDrop(agentId);
        var pending = new PendingDrop(disconnectedAt, expiresAt, connectedSince);
        _drops[agentId] = pending;
        var due = expiresAt - _time.GetUtcNow();
        pending.Timer = _time.CreateTimer(
            _ => _ = EndGraceAsync(agentId, pending), null, due > TimeSpan.Zero ? due : TimeSpan.Zero, Timeout.InfiniteTimeSpan);
    }

    /// <summary>Quem chama segura o lock.</summary>
    private void CancelDrop(string agentId)
    {
        if (_drops.Remove(agentId, out var pending))
        {
            pending.Timer?.Dispose();
        }
    }

    /// <summary>
    /// A graça acabou sem o agente voltar a esta instância. Se ele abriu uma conexão mais nova em outra (a troca de instância), a
    /// mais nova vale: aqui não há queda a gravar nem a anunciar. A consulta fica fora do lock.
    /// </summary>
    private async Task EndGraceAsync(string agentId, PendingDrop pending)
    {
        if (newerConnections is null
            || pending.ConnectedSince is not { } since
            || !await newerConnections.HasNewerThanAsync(agentId, since, CancellationToken.None))
        {
            ExpireDrop(agentId, pending);
            return;
        }

        lock (_gate)
        {
            if (_drops.TryGetValue(agentId, out var current) && ReferenceEquals(current, pending))
            {
                CancelDrop(agentId);
            }
        }
    }

    /// <summary>A graça acabou sem o agente voltar: agora a queda vale, com o instante em que a conexão caiu de fato.</summary>
    private void ExpireDrop(string agentId, PendingDrop pending)
    {
        lock (_gate)
        {
            // Voltou (ou a espera foi trocada por outra) enquanto o temporizador disparava.
            if (!_drops.TryGetValue(agentId, out var current) || !ReferenceEquals(current, pending))
            {
                return;
            }

            CancelDrop(agentId);
            if (_sessions.ContainsKey(agentId))
            {
                return;
            }

            if (presence.MarkDisconnected(agentId, pending.DisconnectedAt) is { } info)
            {
                Announce(info);
            }
        }
    }

    private sealed class PendingDrop(DateTimeOffset disconnectedAt, DateTimeOffset expiresAt, DateTimeOffset? connectedSince)
    {
        /// <summary>Desde quando a sessão que caiu estava aberta; nulo para quem só era esperado de volta.</summary>
        public DateTimeOffset? ConnectedSince { get; } = connectedSince;

        public DateTimeOffset DisconnectedAt { get; } = disconnectedAt;

        public DateTimeOffset ExpiresAt { get; } = expiresAt;

        public ITimer? Timer { get; set; }
    }
}
