namespace UniOver.Modules.Devices.Features.Beacons;

/// <summary>
/// O limite por agente, na memória: a API só guarda ids de agentes que existem no banco, então o tamanho dele é o número de
/// agentes. O limite por IP é do limitador da rota; este é o "por slug" que o limitador nativo não sabe fazer.
/// </summary>
internal sealed class AgentBeaconGate(TimeProvider time)
{
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, (DateTimeOffset Start, int Count)> _beacons = [];
    private readonly Dictionary<(Guid Agent, string Reason), DateTimeOffset> _rejections = [];
    private readonly Dictionary<string, bool> _protocolRefusal = new(StringComparer.Ordinal);
    private (DateTimeOffset Start, int Count) _globalBeacons;
    private (DateTimeOffset Start, int Count) _globalRejections;
    private readonly Dictionary<string, DateTimeOffset> _missing = new(StringComparer.Ordinal);

    /// <summary>O teto geral das balizas por minuto; vale antes de qualquer consulta ao banco.</summary>
    public bool TryAcceptGlobalBeacon() => TryAcceptGlobal(ref _globalBeacons, BeaconLimits.GlobalBeaconsPerMinute);

    /// <summary>O teto geral das anotações de recusa por minuto, separado do das balizas.</summary>
    public bool TryAcceptGlobalRejection() => TryAcceptGlobal(ref _globalRejections, BeaconLimits.GlobalRejectionsPerMinute);

    /// <summary>Esse slug acabou de ser procurado e não existia: repetir o palpite não custa consulta nem gasta o teto.</summary>
    public bool IsKnownMissing(string slug)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (!_missing.TryGetValue(slug, out var until))
            {
                return false;
            }

            if (now < until)
            {
                return true;
            }

            _missing.Remove(slug);
            return false;
        }
    }

    public void RememberMissing(string slug)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (_missing.Count >= BeaconLimits.MissingSlugCapacity)
            {
                _missing.Clear();
            }

            _missing[slug] = now + BeaconLimits.MissingSlugMemory;
        }
    }

    /// <summary>
    /// Pode haver recusa de protocolo anotada para este agente? Desconhecido (processo novo) conta como sim: a primeira conferência
    /// vai ao banco, e daí em diante só se volta lá depois de uma recusa nova. Os agentes são os pareados, então o tamanho é o deles.
    /// </summary>
    public bool MayHaveProtocolRefusal(string slug)
    {
        lock (_gate)
        {
            return !_protocolRefusal.TryGetValue(slug, out var has) || has;
        }
    }

    public void SetProtocolRefusal(string slug, bool has)
    {
        lock (_gate)
        {
            _protocolRefusal[slug] = has;
        }
    }

    private bool TryAcceptGlobal(ref (DateTimeOffset Start, int Count) bucket, int limit)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (now - bucket.Start >= BeaconLimits.Window)
            {
                bucket = (now, 1);
                return true;
            }

            if (bucket.Count >= limit)
            {
                return false;
            }

            bucket = (bucket.Start, bucket.Count + 1);
            return true;
        }
    }

    public bool TryAcceptBeacon(Guid agentId)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (!_beacons.TryGetValue(agentId, out var window) || now - window.Start >= BeaconLimits.Window)
            {
                _beacons[agentId] = (now, 1);
                return true;
            }

            if (window.Count >= BeaconLimits.PerAgentPerMinute)
            {
                return false;
            }

            _beacons[agentId] = (window.Start, window.Count + 1);
            return true;
        }
    }

    /// <summary>Uma recusa por minuto, por agente <b>e por motivo</b>: um token inventado não ocupa a vaga da recusa de protocolo.</summary>
    public bool TryAcceptRejection(Guid agentId, string reason)
    {
        var now = time.GetUtcNow();
        lock (_gate)
        {
            if (_rejections.TryGetValue((agentId, reason), out var last) && now - last < BeaconLimits.RejectionInterval)
            {
                return false;
            }

            _rejections[(agentId, reason)] = now;
            return true;
        }
    }
}
