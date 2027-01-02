using System.Text.Json;
using System.Text.Json.Serialization;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Features;

/// <param name="Connection"><c>none</c>, <c>ok</c>, <c>refused</c> (o token não vale mais) ou <c>busy</c> (o fabricante não atende agora).
/// It is the one of the account; without one, <c>ok</c> or <c>busy</c> for the units received.</param>
public sealed record ClimateUnitsResponse(string Connection, IReadOnlyList<ClimateUnitResponse> Units);

/// <summary>Um resultado para cada aparelho que a conta usa, na ordem da lista.</summary>
public sealed record ClimateOffResponse(IReadOnlyList<ClimateUnitOffResponse> Units);

/// <param name="Result"><c>off</c> (desligou agora), <c>already</c> (já estava desligado), <c>offline</c> (sem conexão) ou <c>failed</c>.</param>
public sealed record ClimateUnitOffResponse(string Id, string Result);

/// <summary><paramref name="State"/> e <paramref name="Can"/> dizem, em campos fixos, o mesmo que <paramref name="Controls"/>.</summary>
/// <param name="Until">The first instant without the access to a received unit; absent without an end and in one's own.</param>
/// <param name="SharedBy">The account that shares the unit, the holder of the family in <c>GET /identity/household</c>; absent in one's own.</param>
public sealed record ClimateUnitResponse(
    string Id,
    string Name,
    bool Online,
    ClimateStateResponse State,
    ClimateAbilitiesResponse Can,
    IReadOnlyList<ClimateControlResponse> Controls,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTimeOffset? Until = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] Guid? SharedBy = null);

/// <summary>Nulo é "o aparelho não diz".</summary>
public sealed record ClimateStateResponse(
    bool Power, string? Mode, decimal? Target, decimal? Current, string? Fan, int? OffInMinutes, DateTimeOffset ReadAt)
{
    /// <summary>Os ventos que cabem no campo fixo; um mais fino só aparece no controle.</summary>
    private static readonly string[] Fans = ["auto", "low", "medium", "high"];

    internal static bool HasFan(string? fan) => Fans.Contains(fan, StringComparer.Ordinal);

    internal static ClimateStateResponse From(ClimateState state, DateTimeOffset readAt)
    {
        var fan = state[ClimateCatalog.Fan] as string;
        return new(
            state[ClimateCatalog.Power] is true,
            state.Mode,
            state[ClimateCatalog.Target] as decimal?,
            state.Current,
            HasFan(fan) ? fan : null,
            (int?)(state[ClimateCatalog.OffTimer] as decimal?),
            readAt);
    }
}

/// <summary>O que este aparelho aceita agora. Sem faixa de temperatura no modo atual, os três limites vêm nulos.</summary>
public sealed record ClimateAbilitiesResponse(
    IReadOnlyList<string> Modes, IReadOnlyList<string> Fan, decimal? Min, decimal? Max, decimal? Step, bool OffTimer)
{
    internal static ClimateAbilitiesResponse From(ClimateProfile? profile, string? mode)
    {
        var target = profile?.Find<RangeAbility>(ClimateCatalog.Target)?.For(mode);
        return new(
            [.. profile?.Find<ChoiceAbility>(ClimateCatalog.Mode)?.Options.Keys ?? []],
            [.. (profile?.Find<ChoiceAbility>(ClimateCatalog.Fan)?.Options.Keys ?? []).Where(ClimateStateResponse.HasFan)],
            target?.Min,
            target?.Max,
            target?.Step,
            profile?.Find<TimerAbility>(ClimateCatalog.OffTimer) is not null);
    }
}

/// <param name="Kind"><c>switch</c>, <c>choice</c>, <c>range</c>, <c>timer</c> (minutos) ou <c>info</c> (só se lê).</param>
/// <param name="Place">Onde desenhar um controle que a tela não conhece: <c>main</c>, <c>air</c>, <c>comfort</c>, <c>time</c> ou <c>info</c>.</param>
/// <param name="Value">Verdadeiro ou falso, o id da opção ou um número, conforme o tipo. Nulo é "o aparelho não diz".</param>
/// <param name="Blocked">O motivo curto de o aparelho não aceitar o controle agora; ausente quando aceita.</param>
public sealed record ClimateControlResponse(
    string Id,
    string Kind,
    string Place,
    string Label,
    object? Value,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<ClimateOptionResponse>? Options = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] decimal? Min = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] decimal? Max = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] decimal? Step = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Unit = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Blocked = null)
{
    internal static ClimateControlResponse From(ClimateAbility ability, ClimateState state)
    {
        var (id, place, label, unit) = ClimateCatalog.Of(ability.Id);
        var control = new ClimateControlResponse(
            id, "info", place, label, state[id], Unit: unit, Blocked: ClimateRules.Blocked(ability, state[ClimateCatalog.Power], state.Mode));
        switch (ability)
        {
            case SwitchAbility:
                return control with { Kind = "switch" };
            case ChoiceAbility choice:
                return control with { Kind = "choice", Options = [.. ClimateCatalog.OptionsOf(choice).Select(o => new ClimateOptionResponse(o.Id, o.Label))] };
            case RangeAbility range:
                // Num modo sem faixa, os limites são os do primeiro modo que tem uma.
                var limits = range.For(state.Mode) ?? range.ByMode.Values.First();
                return control with { Kind = "range", Min = limits.Min, Max = limits.Max, Step = limits.Step };
            case TimerAbility timer:
                // A step is only told when it is not one minute.
                return control with { Kind = "timer", Max = timer.Max, Step = timer.HasMinutes ? null : 60 };
            default:
                return control;
        }
    }
}

public sealed record ClimateOptionResponse(string Id, string Label);

/// <summary>Só o que veio muda; ao menos uma função é obrigatória, e cada uma vem de um jeito só.</summary>
/// <param name="Set">O valor novo de cada controle, pelo id. Nulo apaga um temporizador.</param>
public sealed record ClimateChangeRequest(
    bool? Power, string? Mode, decimal? Target, string? Fan, IReadOnlyDictionary<string, JsonElement>? Set = null)
{
    /// <summary>As mudanças pelo id do controle; nulo quando a mesma função veio nas duas formas.</summary>
    internal Dictionary<string, object?>? Changes()
    {
        var changes = (Set ?? new Dictionary<string, JsonElement>()).ToDictionary(s => s.Key, s => ClimateValue.Of(s.Value), StringComparer.Ordinal);
        (string Id, object? Value)[] fields =
            [(ClimateCatalog.Power, Power), (ClimateCatalog.Mode, Mode), (ClimateCatalog.Target, Target), (ClimateCatalog.Fan, Fan)];
        return fields.Where(f => f.Value is not null).All(f => changes.TryAdd(f.Id, f.Value)) ? changes : null;
    }
}

public sealed record ClimateOffTimerRequest(int Minutes);

/// <summary>Classe, e não registro: um registro escreveria o token no <c>ToString</c>.</summary>
public sealed class ClimateConnectionRequest
{
    public string? Token { get; init; }

    /// <summary>The two letters of the country of the account. Without it the server finds the country by itself.</summary>
    public string? Country { get; init; }
}
