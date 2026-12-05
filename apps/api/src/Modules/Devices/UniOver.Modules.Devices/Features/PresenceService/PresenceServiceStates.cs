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
/// <remarks>
/// A revogação fecha só o que já está registrado. Uma conexão validada antes da revogação e registrada depois dela seria
/// esquecida; por isso a abertura guarda a <see cref="AdmissionMark"/> antes de ler o token no banco, e o registro é
/// recusado quando o agente teve uma revogação depois dessa marca. Uma emissão nova depois da revogação não é afetada:
/// a abertura dela lê uma marca já posterior.
/// </remarks>
internal sealed class PresenceServiceStates
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Entry> _bySlug = new(StringComparer.Ordinal);
    private readonly Dictionary<string, long> _lastRevocation = new(StringComparer.Ordinal);
    private long _revocations;

    /// <summary>A marca que a abertura guarda antes de validar o token: as revogações vistas até aqui.</summary>
    public long AdmissionMark()
    {
        lock (_gate)
        {
            return _revocations;
        }
    }

    /// <summary>
    /// Registra a conexão como a atual do agente, com a substituída (se havia) em <paramref name="replaced"/>. <c>false</c>
    /// quando o agente teve uma revogação depois de <paramref name="admissionMark"/>: a conexão não entra, e o chamador a fecha.
    /// </summary>
    public bool TryAttach(IAgentSession session, long admissionMark, out IAgentSession? replaced)
    {
        ArgumentNullException.ThrowIfNull(session);
        lock (_gate)
        {
            replaced = null;
            if (_lastRevocation.TryGetValue(session.AgentId, out var revokedAt) && revokedAt > admissionMark)
            {
                return false;
            }

            var previous = _bySlug.GetValueOrDefault(session.AgentId)?.Session;
            _bySlug[session.AgentId] = new Entry(session);
            replaced = ReferenceEquals(previous, session) ? null : previous;
            return true;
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

    /// <summary>
    /// Fecha a conexão viva do serviço de presença do agente, se houver (revogação do agente ou do token de presença). Com
    /// <see cref="AgentCloseReason.Revoked"/>, também recusa as aberturas do agente já validadas e ainda não registradas.
    /// </summary>
    public async Task CloseAsync(string agentId, AgentCloseReason reason, CancellationToken cancellationToken)
    {
        IAgentSession? session;
        lock (_gate)
        {
            if (reason == AgentCloseReason.Revoked)
            {
                _lastRevocation[agentId] = ++_revocations;
            }

            session = _bySlug.GetValueOrDefault(agentId)?.Session;
        }

        if (session is not null)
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
