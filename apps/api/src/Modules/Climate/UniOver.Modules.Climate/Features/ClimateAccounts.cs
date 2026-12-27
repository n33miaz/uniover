using System.Collections.Concurrent;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Features;

/// <summary>Um aparelho como foi lido pela última vez.</summary>
internal sealed record KnownUnit(
    Guid Id, string MakerId, string Name, bool Online, ClimateProfile? Profile, ClimateState State, DateTimeOffset ReadAt)
{
    public ClimateUnitResponse ToResponse() => new(
        Id.ToString(),
        Name,
        Online,
        ClimateStateResponse.From(State, ReadAt),
        ClimateAbilitiesResponse.From(Profile, State.Mode),
        [.. (Profile?.Abilities ?? []).Select(ability => ClimateControlResponse.From(ability, State))]);
}

/// <summary>
/// O que o processo lembra de uma conta: a última leitura e até quando ela vale. Tudo que fala com o fabricante em nome da conta
/// passa por <see cref="EnterAsync"/>, um de cada vez: dois pedidos iguais fazem uma chamada só, e desconectar nunca é desfeito
/// por uma leitura que já estava no ar.
/// </summary>
internal sealed class ClimateAccountMemory : IDisposable
{
    private readonly SemaphoreSlim _turn = new(1, 1);

    public string Connection { get; private set; } = ClimateConnections.None;

    public IReadOnlyList<KnownUnit> Units { get; private set; } = [];

    public DateTimeOffset FreshUntil { get; set; }

    /// <summary>Até quando nada é chamado, depois de o fabricante recusar por excesso.</summary>
    public DateTimeOffset BusyUntil { get; private set; }

    /// <summary>Antes disto o consumo não é pedido de novo, depois de uma falha dele.</summary>
    public DateTimeOffset EnergyAfter { get; set; }

    /// <summary>O token não tem a permissão de consumo.</summary>
    public bool EnergyDenied { get; set; }

    public async Task<IDisposable> EnterAsync(CancellationToken cancellationToken)
    {
        await _turn.WaitAsync(cancellationToken);
        return new Turn(_turn);
    }

    public void Set(string connection, IReadOnlyList<KnownUnit> units) => (Connection, Units) = (connection, units);

    /// <summary>O fabricante não atende agora: os aparelhos ficam como foram vistos por último.</summary>
    public void MarkBusy(DateTimeOffset? until = null)
    {
        Connection = ClimateConnections.Busy;
        BusyUntil = until ?? BusyUntil;
    }

    public void Replace(KnownUnit unit) => Units = [.. Units.Select(u => u.Id == unit.Id ? unit : u)];

    /// <summary>A conexão mudou: nada do que se sabia vale.</summary>
    public void Forget()
    {
        Set(ClimateConnections.None, []);
        FreshUntil = default;
        EnergyAfter = default;
        EnergyDenied = false;
    }

    public void Dispose() => _turn.Dispose();

    private sealed class Turn(SemaphoreSlim turn) : IDisposable
    {
        private SemaphoreSlim? _turn = turn;

        public void Dispose() => Interlocked.Exchange(ref _turn, null)?.Release();
    }
}

internal static class ClimateConnections
{
    public const string None = "none";
    public const string Ok = "ok";
    public const string Refused = "refused";
    public const string Busy = "busy";
}

/// <summary>
/// A memória de cada conta que usou o módulo neste processo: uma entrada pequena por pessoa, sem token. Pressupõe uma instância da
/// API, como outros serviços dela; na troca de instância do deploy cada uma faz as próprias leituras.
/// </summary>
internal sealed class ClimateAccounts : IDisposable
{
    private readonly ConcurrentDictionary<Guid, ClimateAccountMemory> _accounts = new();

    public ClimateAccountMemory Of(Guid userId) => _accounts.GetOrAdd(userId, _ => new ClimateAccountMemory());

    public void Dispose()
    {
        foreach (var account in _accounts.Values)
        {
            account.Dispose();
        }
    }
}
