using System.Diagnostics.CodeAnalysis;
using Microsoft.Extensions.Logging;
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
/// esquecida; por isso a abertura pede uma <see cref="PresenceAdmission"/> antes de ler o token no banco, e o registro é
/// recusado quando o agente teve uma revogação depois da marca dela. Uma emissão nova depois da revogação não é afetada:
/// a abertura dela recebe uma marca já posterior. A revogação só fica guardada enquanto houver abertura pendente com
/// marca anterior a ela.
/// </remarks>
internal sealed partial class PresenceServiceStates(ILogger<PresenceServiceStates>? logger = null)
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, Entry> _bySlug = new(StringComparer.Ordinal);
    private readonly Dictionary<string, long> _lastRevocation = new(StringComparer.Ordinal);
    private readonly HashSet<PresenceAdmission> _pending = [];
    private long _revocations;

    /// <summary>Quantos agentes ainda têm uma revogação guardada.</summary>
    internal int TrackedRevocations
    {
        get
        {
            lock (_gate)
            {
                return _lastRevocation.Count;
            }
        }
    }

    /// <summary>
    /// Começa uma abertura, antes de validar o token: a marca são as revogações vistas até aqui. Ela fica pendente até o
    /// registro da conexão ou o <c>Dispose</c>, o que vier primeiro.
    /// </summary>
    public PresenceAdmission BeginAdmission()
    {
        lock (_gate)
        {
            var admission = new PresenceAdmission(_revocations, Release);
            _pending.Add(admission);
            return admission;
        }
    }

    /// <summary>
    /// Registra a conexão como a atual do agente, com a substituída (se havia) em <paramref name="replaced"/>. <c>false</c>
    /// quando o agente teve uma revogação depois da marca de <paramref name="admission"/>, ou quando a abertura já não está
    /// pendente: a conexão não entra, e o chamador a fecha. A abertura deixa de estar pendente aqui.
    /// </summary>
    public bool TryAttach(IAgentSession session, PresenceAdmission admission, out IAgentSession? replaced)
    {
        ArgumentNullException.ThrowIfNull(session);
        ArgumentNullException.ThrowIfNull(admission);
        lock (_gate)
        {
            replaced = null;

            // Fora das pendentes, a revogação que a recusaria pode já ter sido descartada.
            if (!_pending.Remove(admission))
            {
                return false;
            }

            var revoked = _lastRevocation.TryGetValue(session.AgentId, out var revokedAt) && revokedAt > admission.Mark;
            PruneRevocations();
            if (revoked)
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
                PruneRevocations();
            }

            session = _bySlug.GetValueOrDefault(agentId)?.Session;
        }

        if (session is null)
        {
            return;
        }

        try
        {
            await session.CloseAsync(reason, cancellationToken);
        }
        catch when (reason == AgentCloseReason.Revoked)
        {
            // A revogação já foi gravada: falha ao fechar o socket não pode deixar a conexão no ar.
            Detach(session);
            try
            {
                await session.DisposeAsync();
            }
#pragma warning disable CA1031 // A revogação já foi gravada e a conexão saiu do registro, mesmo se o socket não puder fechar.
            catch (Exception ex)
#pragma warning restore CA1031
            {
                if (logger is not null)
                {
                    LogDisposeFailed(logger, agentId, ex.GetType().Name);
                }
            }
        }
    }

    [LoggerMessage(Level = LogLevel.Warning, Message = "A conexão de presença revogada do agente {AgentId} não pôde ser descartada ({ErrorType}).")]
    private static partial void LogDisposeFailed(ILogger logger, string agentId, string errorType);

    private void Release(PresenceAdmission admission)
    {
        lock (_gate)
        {
            // Repetir não solta outra abertura, mesmo com a mesma marca: a saída é por instância.
            if (_pending.Remove(admission))
            {
                PruneRevocations();
            }
        }
    }

    /// <summary>Descarta as revogações que nenhuma abertura pendente começou antes. Chamar com o <c>_gate</c> tomado.</summary>
    private void PruneRevocations()
    {
        if (_lastRevocation.Count == 0)
        {
            return;
        }

        var oldest = long.MaxValue;
        foreach (var admission in _pending)
        {
            oldest = Math.Min(oldest, admission.Mark);
        }

        foreach (var (agentId, revokedAt) in _lastRevocation)
        {
            if (revokedAt <= oldest)
            {
                _lastRevocation.Remove(agentId);
            }
        }
    }

    private sealed class Entry(IAgentSession session)
    {
        public IAgentSession Session { get; } = session;

        public PresenceServiceReport? Last { get; set; }
    }
}
