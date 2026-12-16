namespace UniOver.Modules.Devices.Features.ConnectSessions;

/// <summary>
/// Acorda na hora quem espera um pareamento ou uma instalação mudar. Vale nesta instância; quem espera sempre relê o banco, então
/// um aviso perdido (troca de instância) só atrasa até a consulta seguinte.
/// </summary>
internal sealed class PairingSignals
{
    private readonly Lock _gate = new();
    private readonly Dictionary<Guid, List<Listener>> _listeners = [];

    public int Waiting
    {
        get
        {
            lock (_gate)
            {
                return _listeners.Count;
            }
        }
    }

    /// <summary>Comece a escutar antes de ler o estado: uma mudança entre a leitura e a espera não se perde.</summary>
    public Listener Listen(Guid id)
    {
        var listener = new Listener(this, id);
        lock (_gate)
        {
            if (!_listeners.TryGetValue(id, out var list))
            {
                _listeners[id] = list = [];
            }

            list.Add(listener);
        }

        return listener;
    }

    public void Raise(Guid id)
    {
        lock (_gate)
        {
            foreach (var listener in _listeners.GetValueOrDefault(id) ?? [])
            {
                listener.Signal();
            }
        }
    }

    private void Remove(Listener listener)
    {
        lock (_gate)
        {
            if (_listeners.TryGetValue(listener.Id, out var list) && list.Remove(listener) && list.Count == 0)
            {
                _listeners.Remove(listener.Id);
            }
        }
    }

    internal sealed class Listener(PairingSignals owner, Guid id) : IDisposable
    {
        private readonly TaskCompletionSource _signal = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Guid Id { get; } = id;

        public void Signal() => _signal.TrySetResult();

        /// <summary><c>true</c> quando algo mudou; <c>false</c> quando o tempo passou sem mudança.</summary>
        public async Task<bool> WaitAsync(TimeSpan limit, TimeProvider time, CancellationToken cancellationToken)
        {
            try
            {
                await _signal.Task.WaitAsync(limit, time, cancellationToken);
                return true;
            }
            catch (TimeoutException)
            {
                return false;
            }
        }

        public void Dispose() => owner.Remove(this);
    }
}
