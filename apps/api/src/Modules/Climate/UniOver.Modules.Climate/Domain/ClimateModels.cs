namespace UniOver.Modules.Climate.Domain;

/// <summary>O que o aparelho diz de si agora. Nulo é "o aparelho não diz".</summary>
internal sealed record ClimateState(bool Power, string? Mode, decimal? Target, decimal? Current, string? Fan, int? OffInMinutes)
{
    public static ClimateState Unknown { get; } = new(false, null, null, null, null, null);
}

/// <summary>A faixa de temperatura que o aparelho aceita e a propriedade que a grava.</summary>
internal sealed record TargetRange(string Property, decimal Min, decimal Max, decimal Step)
{
    public bool Accepts(decimal value) => value >= Min && value <= Max && (value - Min) % Step == 0;
}

/// <summary>O temporizador de desligar: o recurso dele e os limites que o aparelho informa (nulo: não informa).</summary>
/// <param name="Unset">O aparelho aceita apagar o temporizador por nome, em vez de zerar as horas.</param>
internal sealed record OffTimer(string Resource, bool HasMinutes, decimal? MaxHours, bool Unset)
{
    public bool Accepts(int minutes) => (HasMinutes || minutes % 60 == 0) && (MaxHours is not { } max || minutes <= max * 60);
}

/// <summary>
/// O que UM aparelho aceita, lido do perfil dele: os nomes do contrato apontam para os valores do fabricante, na ordem em que
/// o aparelho os informa. Nunca uma lista fixa.
/// </summary>
/// <param name="Target">A temperatura que vale em qualquer modo; sem ela, vale a do modo em <paramref name="TargetByMode"/>.</param>
internal sealed record ClimateProfile(
    bool Power,
    IReadOnlyDictionary<string, string> Modes,
    IReadOnlyDictionary<string, string> Fans,
    string FanProperty,
    TargetRange? Target,
    IReadOnlyDictionary<string, TargetRange> TargetByMode,
    OffTimer? OffTimer)
{
    public TargetRange? TargetFor(string? mode) => Target ?? (mode is null ? null : TargetByMode.GetValueOrDefault(mode));
}

/// <summary>Um comando já conferido contra o perfil do aparelho. O fabricante recebe um de cada vez.</summary>
internal abstract record ClimateOrder
{
    public sealed record Power(bool On) : ClimateOrder;

    public sealed record Mode(string Value) : ClimateOrder;

    public sealed record Target(TargetRange Range, decimal Value) : ClimateOrder;

    public sealed record Fan(string Value) : ClimateOrder;

    /// <summary>Zero apaga o temporizador.</summary>
    public sealed record OffIn(int Minutes) : ClimateOrder;
}

/// <summary>Transforma um pedido em comandos, ou o recusa inteiro: nada é enviado pela metade por algo que o aparelho não tem.</summary>
internal static class ClimateRules
{
    public const int MaxOffTimerMinutes = 24 * 60;

    /// <summary>Os comandos na ordem de envio (ligar primeiro, desligar por último); nulo quando o aparelho não aceita algum.</summary>
    public static IReadOnlyList<ClimateOrder>? Plan(
        ClimateProfile profile, ClimateState state, bool? power, string? mode, decimal? target, string? fan)
    {
        var orders = new List<ClimateOrder>();
        if (mode is not null)
        {
            if (!profile.Modes.ContainsKey(mode))
            {
                return null;
            }

            orders.Add(new ClimateOrder.Mode(mode));
        }

        if (target is { } degrees)
        {
            if (profile.TargetFor(mode ?? state.Mode) is not { } range || !range.Accepts(degrees))
            {
                return null;
            }

            orders.Add(new ClimateOrder.Target(range, degrees));
        }

        if (fan is not null)
        {
            if (!profile.Fans.ContainsKey(fan))
            {
                return null;
            }

            orders.Add(new ClimateOrder.Fan(fan));
        }

        if (power is { } on)
        {
            if (!profile.Power)
            {
                return null;
            }

            orders.Insert(on ? 0 : orders.Count, new ClimateOrder.Power(on));
        }

        return orders;
    }

    public static IReadOnlyList<ClimateOrder>? PlanOffTimer(ClimateProfile profile, int minutes) =>
        profile.OffTimer?.Accepts(minutes) == true ? [new ClimateOrder.OffIn(minutes)] : null;
}
