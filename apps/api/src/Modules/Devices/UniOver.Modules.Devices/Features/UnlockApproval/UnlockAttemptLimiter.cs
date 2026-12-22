namespace UniOver.Modules.Devices.Features.UnlockApproval;

/// <summary>
/// Tentativas de aprovação por minuto, por pessoa e por PC. É do módulo (e não só da política da rota) para a recusa
/// deixar uma linha na auditoria. Em memória e da instância.
/// </summary>
internal sealed class UnlockAttemptLimiter(TimeProvider time)
{
    private static readonly TimeSpan Window = TimeSpan.FromMinutes(1);
    private readonly object _gate = new();
    private readonly Dictionary<(bool Pc, Guid Id), (DateTimeOffset Start, int Used)> _windows = [];

    public bool TryTakePerson(Guid userId, int limit) => TryTake((false, userId), limit);

    public bool TryTakePc(Guid agentId, int limit) => TryTake((true, agentId), limit);

    private bool TryTake((bool Pc, Guid Id) key, int limit)
    {
        lock (_gate)
        {
            // Poucas pessoas e PCs passam por aqui: varrer a cada tentativa é barato e o dicionário não cresce.
            var now = time.GetUtcNow();
            foreach (var expired in _windows.Where(w => now - w.Value.Start >= Window).Select(w => w.Key).ToList())
            {
                _windows.Remove(expired);
            }

            var (start, used) = _windows.GetValueOrDefault(key, (now, 0));
            if (used >= limit)
            {
                return false;
            }

            _windows[key] = (start, used + 1);
            return true;
        }
    }
}
