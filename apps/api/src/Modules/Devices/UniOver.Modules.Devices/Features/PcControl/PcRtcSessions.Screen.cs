namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Os canais ligados ao de controle (tela e arquivos): abertura, renovação do prazo e fim da negociação.</summary>
internal sealed partial class PcRtcSessions
{
    /// <summary>
    /// As telas deste PC que são de outra pessoa ou de outra sessão de login. A tela pode esperar no PC o próximo canal do mesmo aparelho, e o
    /// agente não sabe de quem é a conta: quem abre o canal de controle as fecha antes de entregar o token com que ele se autentica.
    /// </summary>
    public IReadOnlyList<PcRtcSession> ScreensOfAnotherLogin(PcRtcSession control)
    {
        ArgumentNullException.ThrowIfNull(control);
        lock (_gate)
        {
            return Visible.Where(s => s.Scopes == PcRtcScopes.Screen
                && string.Equals(s.AgentSlug, control.AgentSlug, StringComparison.Ordinal)
                && (s.UserId != control.UserId || s.SessionFamily != control.SessionFamily)).ToList();
        }
    }

    /// <summary>
    /// Abre o canal da tela ou, com <paramref name="scope"/>, o dos arquivos, ligado ao canal de controle do mesmo login. Substitui só o
    /// anterior do mesmo tipo neste PC.
    /// </summary>
    public PcRtcSession? TryOpenScreen(
        Guid userId, Guid agentId, string agentSlug, Guid? family, Guid parentId, out IReadOnlyList<PcRtcSession> previous,
        PcRtcScopes scope = PcRtcScopes.Screen)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (!HasScreenParentLocked(parentId, userId, agentId, family, now))
            {
                previous = [];
                return null;
            }

            previous = Visible.Where(s => s.Scopes == scope && s.AgentId == agentId).ToList();
            return OpenLocked(userId, agentId, agentSlug, family, scope, null, now, parentId);
        }
    }

    /// <summary>
    /// A sessão de tela que pode ter o prazo renovado: aberta, desta pessoa, deste PC e da mesma sessão de login, com um canal de controle vivo.
    /// O canal pode ser o seguinte ao que a abriu: depois de uma queda a tela espera por ele no PC, e o agente confirma que é do mesmo
    /// aparelho (<see cref="FinishNegotiation"/> só então a liga a ele). Se a API reiniciou com a tela aberta, ela não está no registro: o canal de controle reconstruído
    /// (<see cref="PcRtcSession.Restored"/>) a deixa voltar com o id que o app declara (<paramref name="adopted"/>), e quem chama a tira se o
    /// agente disser que não é a dele. Uma sessão já fechada nunca volta, e a que passou do período confirmado não é estendida.
    /// </summary>
    public PcRtcSession? ScreenToExtend(
        Guid sessionId, Guid userId, Guid agentId, string agentSlug, Guid? family, Guid parentId, out bool adopted)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            adopted = false;
            if (!HasScreenParentLocked(parentId, userId, agentId, family, now))
            {
                return null;
            }

            if (_sessions.TryGetValue(sessionId, out var known))
            {
                return !_closing.Contains(sessionId) && known.Scopes == PcRtcScopes.Screen && known.UserId == userId
                    && known.AgentId == agentId && known.SessionFamily == family && !known.RevokePending
                    && (known.NegotiatedUntil is null || known.NegotiatedUntil > now)
                        ? known
                        : null;
            }

            if (!_sessions[parentId].Restored
                || _tombstones.Contains(sessionId, now)
                || Visible.Any(s => s.Scopes == PcRtcScopes.Screen && s.AgentId == agentId))
            {
                return null;
            }

            adopted = true;
            return _sessions[sessionId] = new PcRtcSession(
                sessionId, userId, agentId, agentSlug, now, family, Scopes: PcRtcScopes.Screen, ParentSessionId: parentId);
        }
    }

    private bool HasScreenParentLocked(Guid parentId, Guid userId, Guid agentId, Guid? family, DateTimeOffset now) =>
        family is not null
        && TryGetVisible(parentId, out var parent)
        && parent.UserId == userId && parent.AgentId == agentId && parent.SessionFamily == family
        && parent.Scopes.HasFlag(PcRtcScopes.Pc) && !parent.RevokePending && parent.NegotiatedUntil > now;

    /// <param name="nextParentId">O canal de controle a que a tela passa a estar ligada; nulo, segue no que já tinha.</param>
    public bool FinishNegotiation(Guid sessionId, Guid userId, DateTimeOffset until, Guid? nextParentId = null)
    {
        lock (_gate)
        {
            if (!TryGetVisible(sessionId, out var session) || session.UserId != userId || session.RevokePending
                || (nextParentId ?? session.ParentSessionId) is { } parentId
                    && !HasScreenParentLocked(parentId, userId, session.AgentId, session.SessionFamily, time.GetUtcNow()))
            {
                return false;
            }

            _sessions[sessionId] = session with { NegotiatedUntil = until, ParentSessionId = nextParentId ?? session.ParentSessionId };
            return true;
        }
    }

    /// <summary>
    /// Como <see cref="FinishNegotiation"/>, para a tela que o agente aceitou estender: diz também quando o que falta é só o canal de controle,
    /// que caiu, ou foi trocado pelo que tem a tela agora, enquanto o agente respondia. Um canal ou uma tela com a revogação pendente não é
    /// uma queda.
    /// </summary>
    public PcRtcExtension FinishExtension(Guid sessionId, Guid userId, DateTimeOffset until, Guid parentId)
    {
        lock (_gate)
        {
            if (FinishNegotiation(sessionId, userId, until, parentId))
            {
                return PcRtcExtension.Extended;
            }

            return TryGetVisible(sessionId, out var session) && session.UserId == userId && !session.RevokePending
                && (!TryGetVisible(parentId, out _)
                    || session.ParentSessionId is { } present && present != parentId
                        && HasScreenParentLocked(present, userId, session.AgentId, session.SessionFamily, time.GetUtcNow()))
                    ? PcRtcExtension.ChannelGone
                    : PcRtcExtension.Refused;
        }
    }
}
