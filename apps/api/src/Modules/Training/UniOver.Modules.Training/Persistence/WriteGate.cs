using Npgsql;

namespace UniOver.Modules.Training.Persistence;

/// <summary>
/// Fila de cada linha (ou da carga do catálogo) dentro deste processo, antes de pedir conexão ao banco: só <see cref="Holders"/> pedidos da mesma
/// linha chegam ao banco (um grava e o próximo espera a trava); os outros esperam aqui, sem prender conexão do pool.
/// Entre instâncias da API, quem ordena continua sendo a trava do banco.
/// </summary>
internal sealed class WriteGate
{
    public const int Holders = 2;

    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);

    /// <summary>Linhas com alguém gravando ou esperando: a que ninguém usa sai da memória.</summary>
    public int Count
    {
        get
        {
            lock (_entries)
            {
                return _entries.Count;
            }
        }
    }

    /// <summary>
    /// Espera a vez e devolve o que a solta. O prazo esgotado sai como o do próprio banco (erro transitório, 503).
    /// </summary>
    public async Task<IDisposable> EnterAsync(string key, TimeSpan timeout, CancellationToken cancellationToken)
    {
        Entry? entry;
        lock (_entries)
        {
            if (!_entries.TryGetValue(key, out entry))
            {
                entry = new Entry();
                _entries.Add(key, entry);
            }

            entry.Users++;
        }

        var entered = false;
        try
        {
            entered = await entry.Turns.WaitAsync(timeout, cancellationToken);
        }
        finally
        {
            if (!entered)
            {
                Leave(key, entry);
            }
        }

        return entered
            ? new Turn(this, key, entry)
            : throw new NpgsqlException("A vez de gravar a linha não chegou no prazo.", new TimeoutException());
    }

    private void Leave(string key, Entry entry)
    {
        lock (_entries)
        {
            if (--entry.Users == 0)
            {
                _entries.Remove(key);
                entry.Turns.Dispose();
            }
        }
    }

    private sealed class Entry
    {
        public SemaphoreSlim Turns { get; } = new(Holders, Holders);

        public int Users { get; set; }
    }

    private sealed class Turn(WriteGate gate, string key, Entry entry) : IDisposable
    {
        private int _released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) == 0)
            {
                entry.Turns.Release();
                gate.Leave(key, entry);
            }
        }
    }
}
