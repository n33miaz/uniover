namespace UniOver.Modules.Tv.Adapters;

/// <summary>
/// Índice duplo da vigia de elo: agente para TV e elo visto, e TV para agente vigiado. As duas visões andam juntas;
/// toda mudança passa por aqui para que nunca divirjam. Sem trava própria: quem chama segura a da vigia.
/// </summary>
internal sealed class TvWatchIndex
{
    private readonly Dictionary<string, Entry> _byAgent = new(StringComparer.Ordinal);
    private readonly Dictionary<Guid, string> _agentByTv = [];

    internal sealed record Entry(Guid TvId, string? LinkState);

    public string[] Agents() => [.. _byAgent.Keys];

    public bool TryGet(string agentSlug, out Entry entry) => _byAgent.TryGetValue(agentSlug, out entry!);

    public bool IsWatching(Guid tvId, string agentSlug) =>
        _agentByTv.TryGetValue(tvId, out var current) && string.Equals(current, agentSlug, StringComparison.Ordinal);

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
        _agentByTv[tvId] = agentSlug;
    }

    // Esquece o agente que a TV vigiava, se for outro que não o informado (null esquece qualquer um).
    public void RemoveOtherAgents(Guid tvId, string? agentSlug)
    {
        if (_agentByTv.TryGetValue(tvId, out var watchedAgent)
            && !string.Equals(watchedAgent, agentSlug, StringComparison.Ordinal))
        {
            Unlink(tvId, watchedAgent);
        }
    }

    // Esquece o item do agente se ele pertencia a outra TV.
    public void DetachOtherTv(Guid tvId, string agentSlug)
    {
        if (_byAgent.TryGetValue(agentSlug, out var previous) && previous.TvId != tvId)
        {
            Unlink(previous.TvId, agentSlug);
        }
    }

    // Único ponto que remove: apaga as duas visões do par juntas, mantendo uma o inverso exato da outra.
    private void Unlink(Guid tvId, string agentSlug)
    {
        _byAgent.Remove(agentSlug);
        _agentByTv.Remove(tvId);
    }
}
