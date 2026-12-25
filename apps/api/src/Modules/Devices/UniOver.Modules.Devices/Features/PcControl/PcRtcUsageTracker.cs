namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Guarda o total de uso aceito das sessões. Quem chama segura o trinco de <see cref="PcRtcSessions"/>.</summary>
internal sealed class PcRtcUsageTracker
{
    private readonly Dictionary<Guid, int> _usage = [];
    private readonly Dictionary<Guid, (Guid UserId, string AgentSlug, DateTimeOffset OpenedAt, DateTimeOffset Until)> _closedUsage = [];

    public void Remember(PcRtcSession session, IReadOnlyDictionary<Guid, PcRtcSession> sessions, DateTimeOffset now)
    {
        _closedUsage[session.Id] = (session.UserId, session.AgentSlug, session.OpenedAt, now + PcRtcSessions.ClosedUsageMemory);
        Prune(sessions, now);
        while (_closedUsage.Count > PcRtcSessions.MaxTombstones)
        {
            var oldest = _closedUsage.MinBy(entry => entry.Value.Until).Key;
            _closedUsage.Remove(oldest);
            _usage.Remove(oldest);
        }
    }

    public bool Accepts(Guid sessionId, Guid userId, PcRtcSession? live, DateTimeOffset now) =>
        FindTarget(sessionId, userId, live, now) is not null;

    public (string AgentSlug, int Added)? Record(
        Guid sessionId, Guid userId, int total, IReadOnlyDictionary<Guid, PcRtcSession> sessions, DateTimeOffset now)
    {
        Prune(sessions, now);
        if (FindTarget(sessionId, userId, sessions.GetValueOrDefault(sessionId), now) is not { } target)
        {
            return null;
        }

        var accepted = _usage.GetValueOrDefault(sessionId);
        var ceiling = (int)Math.Ceiling(Math.Max(0, (now - target.OpenedAt + PcRtcSessions.UsageSlack).TotalSeconds));
        var added = Math.Max(0, Math.Min(total, ceiling) - accepted);
        if (added > 0)
        {
            _usage[sessionId] = accepted + added;
        }

        return (target.AgentSlug, added);
    }

    private void Prune(IReadOnlyDictionary<Guid, PcRtcSession> sessions, DateTimeOffset now)
    {
        foreach (var old in _closedUsage.Where(entry => entry.Value.Until <= now).Select(entry => entry.Key).ToList())
        {
            _closedUsage.Remove(old);
        }

        foreach (var orphan in _usage.Keys.Where(id => !sessions.ContainsKey(id) && !_closedUsage.ContainsKey(id)).ToList())
        {
            _usage.Remove(orphan);
        }
    }

    private (string AgentSlug, DateTimeOffset OpenedAt)? FindTarget(Guid sessionId, Guid userId, PcRtcSession? live, DateTimeOffset now)
    {
        if (live is not null)
        {
            return live.UserId == userId && !PcRtcOfferScopes.IsAttached(live.Scopes)
                && now - live.OpenedAt <= PcRtcHandler.MaxLifetime + PcRtcSessions.TokenLifetime
                ? (live.AgentSlug, live.OpenedAt)
                : null;
        }

        return _closedUsage.TryGetValue(sessionId, out var closed) && closed.UserId == userId && closed.Until > now
            ? (closed.AgentSlug, closed.OpenedAt)
            : null;
    }
}
