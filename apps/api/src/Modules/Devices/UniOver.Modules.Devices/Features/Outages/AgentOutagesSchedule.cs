namespace UniOver.Modules.Devices.Features.Outages;

/// <summary>Os prazos do laço das quedas, em memória. Pertence a uma execução de <see cref="AgentOutageWorker"/>, a única que o usa.</summary>
internal sealed class AgentOutagesSchedule(DateTimeOffset startedAt, TimeSpan reserve, DateTimeOffset now)
{
    private static readonly TimeSpan FailureWait = TimeSpan.FromSeconds(30);

    private static readonly TimeSpan MaxFailureWait = TimeSpan.FromMinutes(15);

    private bool _checkNow = true;
    private int _failures;
    private DateTimeOffset? _next;
    private DateTimeOffset _reserveAt = now;
    private TimeSpan? _limit;

    public void Apply(PresenceChange change, DateTimeOffset now)
    {
        if (change.Connected || _limit is null)
        {
            // Voltou (fecha a queda aberta, se houver) ou ainda não se sabe o limite: concilia.
            _checkNow = true;
        }
        else
        {
            var due = AgentOutageMonitor.DueAt(change.LastSignal ?? now, startedAt, _limit.Value);
            _next = _next is null || due < _next ? due : _next;
        }
    }

    public bool IsDue(DateTimeOffset now) => _checkNow || _reserveAt <= now || (_next is not null && _next <= now);

    public void Succeeded(OutageCheck check, DateTimeOffset now)
    {
        _next = check.NextDue;
        _limit = check.Limit;
        _failures = 0;
        _reserveAt = now + reserve;
        _checkNow = false;
    }

    public void Failed(DateTimeOffset now)
    {
        _failures++;
        // Sem o resultado não há prazo confiável: a nova tentativa refaz a conciliação inteira.
        _next = null;
        _reserveAt = now + FailureDelay(_failures);
        _checkNow = false;
    }

    public TimeSpan WaitFrom(DateTimeOffset now)
    {
        var wait = _reserveAt - now;
        if (_next is not null && _next - now < wait)
        {
            wait = _next.Value - now;
        }

        return wait > AgentOutageWorker.MaxSleep ? AgentOutageWorker.MaxSleep : wait;
    }

    private static TimeSpan FailureDelay(int failures)
    {
        var delay = TimeSpan.FromSeconds(FailureWait.TotalSeconds * Math.Pow(2, Math.Min(failures - 1, 6)));
        return delay < MaxFailureWait ? delay : MaxFailureWait;
    }
}
