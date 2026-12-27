using System.Collections.Concurrent;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// Três aparelhos de mentira com capacidades diferentes, por conexão e só em memória: serve para desenvolver a tela sem conta no
/// fabricante. A configuração de produção o recusa na partida.
/// </summary>
internal sealed class SimulatedClimateProvider : IClimateProvider
{
    private static readonly Dictionary<string, TargetRange> NoTargets = [];

    private static readonly (ListedUnit Unit, ClimateProfile Profile, ClimateState State)[] Units =
    [
        (new("completo", "Sala"),
            new(true, Same("cool", "heat", "dry", "fan", "auto"), Same("auto", "low", "medium", "high"), string.Empty,
                new(string.Empty, 16, 30, 0.5m), NoTargets, new(string.Empty, true, null, false)),
            new(true, "cool", 23, 25.5m, "auto", null)),
        (new("frio", "Quarto"),
            new(true, Same("cool", "fan"), Same("low", "high"), string.Empty, new(string.Empty, 18, 30, 1), NoTargets, null),
            new(false, "cool", 22, 27, "low", null)),
        (new("simples", "Escritório"),
            new(true, Same("cool", "heat"), Same(), string.Empty, new(string.Empty, 17, 28, 1), NoTargets, new(string.Empty, false, 12, false)),
            new(true, "heat", 21, null, null, 120)),
    ];

    private readonly ConcurrentDictionary<(string ClientId, string MakerId), ClimateState> _states = new();

    public bool CanServe(string country) => true;

    public Task<ClimateFetch<IReadOnlyList<ListedUnit>>> ListAsync(ClimateAccount account, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<IReadOnlyList<ListedUnit>>(ClimateStatus.Ok, [.. Units.Select(u => u.Unit)]));

    public Task<ClimateFetch<ClimateProfile>> ProfileAsync(ClimateAccount account, string makerId, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<ClimateProfile>(ClimateStatus.Ok, Of(makerId).Profile));

    public Task<ClimateFetch<ClimateState>> StateAsync(ClimateAccount account, string makerId, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<ClimateState>(ClimateStatus.Ok, _states.GetValueOrDefault((account.ClientId, makerId), Of(makerId).State)));

    public Task<ClimateStatus> SendAsync(
        ClimateAccount account, string makerId, ClimateProfile profile, ClimateOrder order, CancellationToken cancellationToken)
    {
        _states.AddOrUpdate((account.ClientId, makerId), _ => Apply(Of(makerId).State, order), (_, state) => Apply(state, order));
        return Task.FromResult(ClimateStatus.Ok);
    }

    private static ClimateState Apply(ClimateState state, ClimateOrder order) => order switch
    {
        ClimateOrder.Power power => state with { Power = power.On, OffInMinutes = power.On ? state.OffInMinutes : null },
        ClimateOrder.Mode mode => state with { Mode = mode.Value },
        ClimateOrder.Target target => state with { Target = target.Value },
        ClimateOrder.Fan fan => state with { Fan = fan.Value },
        ClimateOrder.OffIn off => state with { OffInMinutes = off.Minutes == 0 ? null : off.Minutes },
        _ => state,
    };

    private static (ListedUnit Unit, ClimateProfile Profile, ClimateState State) Of(string makerId) => Units.Single(u => u.Unit.MakerId == makerId);

    private static Dictionary<string, string> Same(params string[] names) => names.ToDictionary(n => n, StringComparer.Ordinal);
}
