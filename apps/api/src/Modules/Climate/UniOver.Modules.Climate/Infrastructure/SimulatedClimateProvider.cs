using System.Collections.Concurrent;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// Aparelhos de mentira com capacidades diferentes, por conexão e só em memória: serve para desenvolver a tela sem conta no
/// fabricante. A configuração de produção o recusa na partida.
/// </summary>
internal sealed class SimulatedClimateProvider : IClimateProvider
{
    private static readonly (ListedUnit Unit, ClimateProfile Profile, ClimateState State)[] Units =
    [
        (new("completo", "Sala"),
            new([Switch("power"), Choice("mode", "cool", "heat", "dry", "fan", "auto"), Degrees(16, 30, 0.5m), Choice("fan", "auto", "low", "medium", "high"), OffTimer()]),
            Now(25.5m, ("power", true), ("mode", "cool"), ("target", 23m), ("fan", "auto"))),
        (new("frio", "Quarto"),
            new([Switch("power"), Choice("mode", "cool", "fan"), Degrees(18, 30, 1), Choice("fan", "low", "high")]),
            Now(27, ("power", false), ("mode", "cool"), ("target", 22m), ("fan", "low"))),
        (new("simples", "Escritório"),
            new([Switch("power"), Choice("mode", "cool", "heat"), Degrees(17, 28, 1), OffTimer(hasMinutes: false, maxHours: 12)]),
            Now(null, ("power", true), ("mode", "heat"), ("target", 21m), ("offTimer", 120m))),
        (new("so-frio", "Varanda"),
            new([Switch("power"), Choice("mode", "cool", "dry", "fan"), Degrees(18, 30, 1, "cool"), Choice("fan", "auto", "breeze", "low", "medium", "high")]),
            Now(25, ("power", true), ("mode", "cool"), ("target", 19m), ("fan", "auto"))),
        (new("quente", "Suíte"),
            new([Switch("power"), Choice("mode", "cool", "heat", "dry"), Degrees(16, 30, 0.5m, "cool", "heat"), Choice("fan", "low", "high"), Switch("swingVertical"), OffTimer()]),
            Now(21.5m, ("power", true), ("mode", "dry"), ("fan", "low"), ("swingVertical", false), ("offTimer", 90m))),
        (new("quatro-vias", "Loja"),
            new([Switch("power"), Choice("mode", "cool", "dry"), Degrees(18, 30, 1), Choice("fan", "low", "high"), Switch("swirl"), OffTimer(), new InfoAbility("filterLeft"), new InfoAbility("fault")]),
            Now(27, ("power", false), ("mode", "cool"), ("target", 23m), ("fan", "high"), ("swirl", false), ("filterLeft", 67m), ("fault", false))),
    ];

    private readonly ConcurrentDictionary<(string ClientId, string MakerId), ClimateState> _states = new();

    public bool CanServe(string country) => true;

    public Task<ClimateFetch<IReadOnlyList<ListedUnit>>> ListAsync(ClimateAccount account, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<IReadOnlyList<ListedUnit>>(ClimateStatus.Ok, [.. Units.Select(u => u.Unit)]));

    public Task<ClimateFetch<ClimateProfile>> ProfileAsync(ClimateAccount account, string makerId, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<ClimateProfile>(ClimateStatus.Ok, Of(makerId).Profile));

    public Task<ClimateFetch<ClimateState>> StateAsync(
        ClimateAccount account, string makerId, ClimateProfile profile, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<ClimateState>(ClimateStatus.Ok, _states.GetValueOrDefault((account.ClientId, makerId), Of(makerId).State)));

    public Task<ClimateStatus> SendAsync(ClimateAccount account, string makerId, ClimateOrder order, CancellationToken cancellationToken)
    {
        _states.AddOrUpdate((account.ClientId, makerId), _ => Apply(Of(makerId).State, order), (_, state) => Apply(state, order));
        return Task.FromResult(ClimateStatus.Ok);
    }

    private static ClimateState Apply(ClimateState state, ClimateOrder order)
    {
        var values = state.Values.ToDictionary(StringComparer.Ordinal);
        values.Remove(order.TurnsOff ? ClimateCatalog.OffTimer : order.Ability.Id);
        if (order.Value is { } value)
        {
            values[order.Ability.Id] = value;
        }

        return state with { Values = values };
    }

    private static (ListedUnit Unit, ClimateProfile Profile, ClimateState State) Of(string makerId) => Units.Single(u => u.Unit.MakerId == makerId);

    private static SwitchAbility Switch(string id) => new(id, string.Empty, string.Empty, true, false);

    private static ChoiceAbility Choice(string id, params string[] options) =>
        new(id, string.Empty, options.ToDictionary(o => o, o => new MakerOption(string.Empty, o), StringComparer.Ordinal));

    /// <param name="modes">Os modos que têm temperatura; nenhum quer dizer todos.</param>
    private static RangeAbility Degrees(decimal min, decimal max, decimal step, params string[] modes)
    {
        var range = new ValueRange(string.Empty, min, max, step);
        return new(ClimateCatalog.Target, string.Empty, modes.Length == 0 ? range : null, modes.ToDictionary(m => m, _ => range, StringComparer.Ordinal));
    }

    private static TimerAbility OffTimer(bool hasMinutes = true, decimal? maxHours = null) =>
        new(ClimateCatalog.OffTimer, string.Empty, string.Empty, hasMinutes, maxHours, false);

    private static ClimateState Now(decimal? current, params (string Id, object Value)[] values) =>
        new(current, values.ToDictionary(v => v.Id, v => v.Value, StringComparer.Ordinal));
}
