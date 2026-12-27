namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// Fonte única da verdade da vigia de elo: um dicionário do agente para a TV que vigia e o elo visto. A outra direção
/// (qual agente assiste cada TV) se deriva deste mesmo dicionário, de modo que as duas visões nunca divergem. Sem
/// trava própria: quem chama segura a da vigia.
/// </summary>
internal sealed class TvWatchIndex
{
    private readonly Dictionary<string, Entry> _byAgent = new(StringComparer.Ordinal);

    internal sealed record Entry(Guid TvId, string? LinkState);

    public string[] Agents() => [.. _byAgent.Keys];

    public bool TryGet(string agentSlug, out Entry entry) => _byAgent.TryGetValue(agentSlug, out entry!);

    public bool IsWatching(Guid tvId, string agentSlug) =>
        _byAgent.TryGetValue(agentSlug, out var entry) && entry.TvId == tvId;

    public void SetLinkState(string agentSlug, Entry entry, string? linkState) =>
        _byAgent[agentSlug] = entry with { LinkState = linkState };

    // O atalho só vale quando o item vigiado ainda é desta TV: o agente pode ter sido assumido por outra.
    public bool TryUpdateKnownLink(Guid tvId, string agentSlug, string? linkState)
    {
        if (!_byAgent.TryGetValue(agentSlug, out var known) || known.TvId != tvId)
        {
            return false;
        }

        if (!string.Equals(known.LinkState, linkState, StringComparison.Ordinal))
        {
            SetLinkState(agentSlug, known, linkState);
        }

        return true;
    }

    public void Watch(Guid tvId, string agentSlug, string? linkState)
    {
        RemoveOtherAgents(tvId, agentSlug);
        DetachOtherTv(tvId, agentSlug);
        _byAgent[agentSlug] = new Entry(tvId, linkState);
    }

    // Esquece o agente que a TV vigiava, se for outro que não o informado (null esquece qualquer um).
    public void RemoveOtherAgents(Guid tvId, string? agentSlug)
    {
        var toRemove = new List<string>();
        foreach (var pair in _byAgent)
        {
            if (pair.Value.TvId == tvId && !string.Equals(pair.Key, agentSlug, StringComparison.Ordinal))
            {
                toRemove.Add(pair.Key);
            }
        }

        foreach (var agent in toRemove)
        {
            _byAgent.Remove(agent);
        }
    }

    // Esquece o item do agente se ele pertencia a outra TV.
    public void DetachOtherTv(Guid tvId, string agentSlug)
    {
        if (_byAgent.TryGetValue(agentSlug, out var previous) && previous.TvId != tvId)
        {
            _byAgent.Remove(agentSlug);
        }
    }
}
