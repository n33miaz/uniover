using System.Diagnostics.CodeAnalysis;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Features.PresenceService;

/// <summary>
/// O que o serviço de presença do PC contou por último, com a conexão dele no ar. Só em memória, como o tempo ligado do
/// <c>hello</c> (ADR 0027): nada disso vai para o banco nem para os eventos de presença.
/// </summary>
/// <param name="BootedAt">Desde quando o PC está ligado, pelo relógio da API (o instante do relato menos o tempo ligado).</param>
/// <param name="Session"><c>none</c>, <c>open</c> ou <c>locked</c>.</param>
/// <param name="Agent"><c>running</c>, <c>stopped</c> ou <c>unknown</c>.</param>
/// <param name="ServiceVersion">Versão do serviço de presença.</param>
/// <param name="ReportedAt">Quando chegou o último relato.</param>
internal sealed record PresenceServiceReport(
    DateTimeOffset BootedAt,
    string Session,
    string Agent,
    string ServiceVersion,
    DateTimeOffset ReportedAt);

/// <summary>
/// As conexões vivas do serviço de presença, uma por agente: a nova substitui a anterior (que o chamador fecha). Só a
/// conexão atual grava o relato e só ela, ao cair, apaga o que se sabia. Não toca na conexão do agente.
/// </summary>
internal sealed class PresenceServiceStates
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Entry> _bySlug = new(StringComparer.Ordinal);

    /// <summary>Registra a conexão como a atual do agente e devolve a que ela substituiu, se havia.</summary>
    public IAgentSession? Attach(IAgentSession session)
    {
        ArgumentNullException.ThrowIfNull(session);
        lock (_gate)
        {
            var previous = _bySlug.GetValueOrDefault(session.AgentId)?.Session;
            _bySlug[session.AgentId] = new Entry(session);
            return ReferenceEquals(previous, session) ? null : previous;
        }
    }

    /// <summary>Guarda o relato; <c>false</c> quando a conexão já não é a atual (foi substituída e o relato é descartado).</summary>
    public bool Record(IAgentSession session, PresenceServiceReport report)
    {
        ArgumentNullException.ThrowIfNull(session);
        lock (_gate)
        {
            if (!_bySlug.TryGetValue(session.AgentId, out var entry) || !ReferenceEquals(entry.Session, session))
            {
                return false;
            }

            entry.Last = report;
            return true;
        }
    }

    /// <summary>A conexão terminou: se era a atual, o agente fica sem serviço de presença no ar.</summary>
    public void Detach(IAgentSession session)
    {
        ArgumentNullException.ThrowIfNull(session);
        lock (_gate)
        {
            if (_bySlug.TryGetValue(session.AgentId, out var entry) && ReferenceEquals(entry.Session, session))
            {
                _bySlug.Remove(session.AgentId);
            }
        }
    }

    /// <summary>O último relato do serviço de presença com a conexão no ar; nulo sem conexão ou antes do primeiro relato.</summary>
    public PresenceServiceReport? Get(string agentId)
    {
        lock (_gate)
        {
            return _bySlug.GetValueOrDefault(agentId)?.Last;
        }
    }

    public bool TryGetSession(string agentId, [NotNullWhen(true)] out IAgentSession? session)
    {
        lock (_gate)
        {
            session = _bySlug.GetValueOrDefault(agentId)?.Session;
            return session is not null;
        }
    }

    /// <summary>Fecha a conexão viva do serviço de presença do agente, se houver (revogação do agente ou do token de presença).</summary>
    public async Task CloseAsync(string agentId, AgentCloseReason reason, CancellationToken cancellationToken)
    {
        if (TryGetSession(agentId, out var session))
        {
            await session.CloseAsync(reason, cancellationToken);
        }
    }

    private sealed class Entry(IAgentSession session)
    {
        public IAgentSession Session { get; } = session;

        public PresenceServiceReport? Last { get; set; }
    }
}
