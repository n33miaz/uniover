namespace UniOver.Modules.Devices.Features.PrelogonAccess;

/// <summary>One turn at a time for each PC, without one PC waiting for another. A gate exists only while somebody holds it or waits for it.</summary>
internal sealed class PcGates
{
    private readonly Lock _lock = new();
    private readonly Dictionary<string, Gate> _gates = new(StringComparer.Ordinal);

    internal int Count
    {
        get
        {
            lock (_lock)
            {
                return _gates.Count;
            }
        }
    }

    /// <summary>Waits for the turn of this PC, which ends with the <c>Dispose</c> of the result. Cancelled, it leaves the line.</summary>
    public async Task<IDisposable> EnterAsync(string slug, CancellationToken cancellationToken)
    {
        Gate? gate;
        lock (_lock)
        {
            if (!_gates.TryGetValue(slug, out gate))
            {
                _gates[slug] = gate = new Gate(slug, this);
            }

            gate.Users++;
        }

        try
        {
            await gate.Turn.WaitAsync(cancellationToken);
            return gate;
        }
        catch
        {
            Leave(gate);
            throw;
        }
    }

    private void Leave(Gate gate)
    {
        lock (_lock)
        {
            if (--gate.Users == 0)
            {
                _gates.Remove(gate.Slug);
                gate.Turn.Dispose();
            }
        }
    }

    private sealed class Gate(string slug, PcGates owner) : IDisposable
    {
        public string Slug { get; } = slug;

        public SemaphoreSlim Turn { get; } = new(1, 1);

        public int Users { get; set; }

        public void Dispose()
        {
            Turn.Release();
            owner.Leave(this);
        }
    }
}
