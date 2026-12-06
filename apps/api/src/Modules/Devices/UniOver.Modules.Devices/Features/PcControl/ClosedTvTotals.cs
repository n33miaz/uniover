namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Memória das somas da TV. Quem chama segura o trinco de <see cref="PcRtcSessions"/>.</summary>
internal sealed class ClosedTvTotals
{
    private readonly Dictionary<Guid, (PcRtcSession Session, DateTimeOffset Until)> _closedTv = [];
    private readonly Dictionary<Guid, DateTimeOffset> _consumedClosedTv = [];

    // A gravação em andamento precisa do prazo original mesmo se a entrada sair da memória.
    private readonly Dictionary<Guid, DateTimeOffset> _closingTv = [];

    public void Remember(PcRtcSession session, DateTimeOffset now)
    {
        if (session.TvId is null || _closingTv.ContainsKey(session.Id)
            || _consumedClosedTv.GetValueOrDefault(session.Id) > now
            || (_closedTv.TryGetValue(session.Id, out var existing) && existing.Until > now))
        {
            return;
        }

        _closedTv[session.Id] = (session, now + PcRtcSessions.ClosedTvMemory);
        if (_closedTv.Count > PcRtcSessions.MaxTombstones)
        {
            _closedTv.Remove(_closedTv.MinBy(entry => entry.Value.Until).Key);
        }
    }

    public PcRtcSession? Claim(string agentSlug, Guid sessionId, DateTimeOffset now)
    {
        if (_consumedClosedTv.GetValueOrDefault(sessionId) > now
            || !_closedTv.TryGetValue(sessionId, out var entry) || entry.Until <= now
            || !string.Equals(entry.Session.AgentSlug, agentSlug, StringComparison.Ordinal)
            || !_closingTv.TryAdd(sessionId, entry.Until))
        {
            return null;
        }

        return entry.Session;
    }

    public void Complete(Guid sessionId, DateTimeOffset now)
    {
        Prune(now);
        _closedTv.Remove(sessionId, out var entry);
        var until = _closingTv.Remove(sessionId, out var reservedUntil) ? reservedUntil : entry.Until;
        if (until > now)
        {
            _consumedClosedTv[sessionId] = until;
            if (_consumedClosedTv.Count > PcRtcSessions.MaxTombstones)
            {
                _consumedClosedTv.Remove(_consumedClosedTv.MinBy(consumed => consumed.Value).Key);
            }
        }
    }

    public void Release(Guid sessionId) => _closingTv.Remove(sessionId);

    public void Prune(DateTimeOffset now)
    {
        foreach (var old in _closedTv.Where(entry => entry.Value.Until <= now).Select(entry => entry.Key).ToList())
        {
            _closedTv.Remove(old);
        }

        foreach (var old in _consumedClosedTv.Where(entry => entry.Value <= now).Select(entry => entry.Key).ToList())
        {
            _consumedClosedTv.Remove(old);
        }
    }
}
