namespace UniOver.Modules.Devices.Features.PcControl;

/// <summary>Lápides das sessões que saíram do registro. Quem chama segura o trinco de <see cref="PcRtcSessions"/>.</summary>
internal sealed class PcRtcTombstones
{
    private readonly Dictionary<Guid, DateTimeOffset> _tombstones = [];

    public void Remember(Guid sessionId, DateTimeOffset now)
    {
        foreach (var old in _tombstones.Where(t => t.Value <= now).Select(t => t.Key).ToList())
        {
            _tombstones.Remove(old);
        }

        _tombstones[sessionId] = now + PcRtcSessions.TombstoneMemory;
        while (_tombstones.Count > PcRtcSessions.MaxTombstones)
        {
            _tombstones.Remove(_tombstones.MinBy(t => t.Value).Key);
        }
    }

    public bool Contains(Guid sessionId, DateTimeOffset now) => _tombstones.TryGetValue(sessionId, out var until) && until > now;
}
