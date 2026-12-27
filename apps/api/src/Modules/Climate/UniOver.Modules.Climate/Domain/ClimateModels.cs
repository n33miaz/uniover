using System.Text.Json;

namespace UniOver.Modules.Climate.Domain;

/// <summary>Um valor simples do JSON: verdadeiro ou falso, texto, número ou nulo. O resto fica como veio, e nenhum controle o aceita.</summary>
internal static class ClimateValue
{
    public static object? Of(JsonElement element) => element.ValueKind switch
    {
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        JsonValueKind.String => element.GetString(),
        JsonValueKind.Number when element.TryGetDecimal(out var number) => number,
        JsonValueKind.Null or JsonValueKind.Undefined => null,
        _ => element,
    };
}

/// <summary>O que o aparelho diz de si agora, pelo id de cada controle. O que falta é "o aparelho não diz".</summary>
internal sealed record ClimateState(decimal? Current, IReadOnlyDictionary<string, object> Values)
{
    public static ClimateState Unknown { get; } = new(null, new Dictionary<string, object>(StringComparer.Ordinal));

    public object? this[string id] => Values.GetValueOrDefault(id);

    public string? Mode => this[ClimateCatalog.Mode] as string;

    /// <summary>O estado depois de o aparelho aceitar desligar: a hora marcada para isso deixa de valer.</summary>
    public ClimateState TurnedOff()
    {
        var values = Values.ToDictionary(StringComparer.Ordinal);
        values.Remove(ClimateCatalog.OffTimer);
        values[ClimateCatalog.Power] = false;
        return this with { Values = values };
    }
}

/// <summary>A faixa de valores que o aparelho aceita e a propriedade que a grava.</summary>
internal sealed record ValueRange(string Property, decimal Min, decimal Max, decimal Step)
{
    public bool Accepts(decimal value) => value >= Min && value <= Max && (value - Min) % Step == 0;
}

/// <summary>Uma função que o aparelho tem, com o que o fabricante precisa para a mudar.</summary>
internal abstract record ClimateAbility(string Id)
{
    /// <summary>Se o valor serve para esta função no modo dado.</summary>
    public abstract bool Accepts(object? value, string? mode);
}

internal sealed record SwitchAbility(string Id, string Resource, string Property, object On, object Off) : ClimateAbility(Id)
{
    public override bool Accepts(object? value, string? mode) => value is bool;
}

/// <param name="Options">O id de cada opção e onde o fabricante a grava, na ordem em que o aparelho as informa.</param>
internal sealed record ChoiceAbility(string Id, string Resource, IReadOnlyDictionary<string, MakerOption> Options) : ClimateAbility(Id)
{
    public override bool Accepts(object? value, string? mode) => value is string option && Options.ContainsKey(option);
}

internal sealed record MakerOption(string Property, string Value);

/// <param name="Any">A faixa que vale em qualquer modo; sem ela, vale a do modo em <paramref name="ByMode"/>.</param>
internal sealed record RangeAbility(string Id, string Resource, ValueRange? Any, IReadOnlyDictionary<string, ValueRange> ByMode) : ClimateAbility(Id)
{
    public ValueRange? For(string? mode) => Any ?? (mode is null ? null : ByMode.GetValueOrDefault(mode));

    public override bool Accepts(object? value, string? mode) => value is decimal number && For(mode)?.Accepts(number) == true;
}

/// <param name="Suffix">O fim do nome das propriedades no fabricante: <c>Start</c> ou <c>Stop</c>.</param>
/// <param name="Unset">O aparelho aceita apagar o temporizador por nome, em vez de zerar as horas.</param>
internal sealed record TimerAbility(string Id, string Resource, string Suffix, bool HasMinutes, decimal? MaxHours, bool Unset) : ClimateAbility(Id)
{
    public decimal Max => Math.Min(ClimateRules.MaxTimerMinutes, (MaxHours ?? 24) * 60);

    /// <summary>Nulo apaga o temporizador.</summary>
    public override bool Accepts(object? value, string? mode) =>
        value is null || (value is decimal minutes && minutes >= 1 && minutes <= Max && minutes % (HasMinutes ? 1 : 60) == 0);
}

internal sealed record InfoAbility(string Id) : ClimateAbility(Id)
{
    public override bool Accepts(object? value, string? mode) => false;
}

/// <summary>O que UM aparelho tem, lido do perfil dele e na ordem do catálogo. Nunca uma lista fixa.</summary>
internal sealed class ClimateProfile(IEnumerable<ClimateAbility> abilities)
{
    public IReadOnlyList<ClimateAbility> Abilities { get; } = [.. abilities.OrderBy(a => ClimateCatalog.PositionOf(a.Id))];

    public T? Find<T>(string id)
        where T : ClimateAbility => Abilities.OfType<T>().FirstOrDefault(a => a.Id == id);
}

/// <summary>Uma mudança já conferida contra o perfil do aparelho. O fabricante recebe uma de cada vez.</summary>
/// <param name="Mode">O modo em que o aparelho estará: é ele que decide a propriedade da temperatura.</param>
internal sealed record ClimateOrder(ClimateAbility Ability, object? Value, string? Mode)
{
    public bool TurnsOn => Ability.Id == ClimateCatalog.Power && Value is true;

    public bool TurnsOff => Ability.Id == ClimateCatalog.Power && Value is false;
}

/// <summary>Transforma um pedido em comandos, ou o recusa inteiro: nada é enviado pela metade por algo que o aparelho não tem.</summary>
internal static class ClimateRules
{
    public const int MaxTimerMinutes = 24 * 60;

    /// <summary>Por que o aparelho não aceita a função agora; nulo quando aceita.</summary>
    public static string? Blocked(ClimateAbility ability, object? power, string? mode) => ability switch
    {
        InfoAbility or { Id: ClimateCatalog.Power or ClimateCatalog.OnTimer } => null,
        _ when power is false => "Ligue o ar",
        RangeAbility range when range.For(mode) is null => ClimateCatalog.OnlyIn(range.ByMode.Keys),
        _ => null,
    };

    /// <summary>Os comandos na ordem de envio (ligar primeiro, desligar por último); nulo quando o aparelho não aceita algum.</summary>
    public static IReadOnlyList<ClimateOrder>? Plan(ClimateProfile profile, ClimateState state, IReadOnlyDictionary<string, object?> changes)
    {
        // Ligar e trocar de modo no mesmo pedido liberam o que dependia deles; desligar vai por último e não bloqueia nada.
        var power = changes.GetValueOrDefault(ClimateCatalog.Power) is true ? true : state[ClimateCatalog.Power];
        var mode = changes.GetValueOrDefault(ClimateCatalog.Mode) as string ?? state.Mode;
        var asked = profile.Abilities.Where(a => changes.ContainsKey(a.Id)).ToList();
        return asked.Count == changes.Count && asked.All(a => Blocked(a, power, mode) is null && a.Accepts(changes[a.Id], mode))
            ? [.. asked.Select(a => new ClimateOrder(a, changes[a.Id], mode)).OrderBy(o => o.TurnsOff)]
            : null;
    }
}
