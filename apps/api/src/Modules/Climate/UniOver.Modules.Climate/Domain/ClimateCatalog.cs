using System.Globalization;

namespace UniOver.Modules.Climate.Domain;

/// <summary>
/// A lista fechada de controles e de opções, na ordem em que saem na resposta, com a palavra de cada um. Nenhum nome do
/// fabricante passa daqui.
/// </summary>
internal static class ClimateCatalog
{
    public const string Power = "power";
    public const string Mode = "mode";
    public const string Target = "target";
    public const string Fan = "fan";
    public const string OnTimer = "onTimer";
    public const string OffTimer = "offTimer";
    public const string Sleep = "sleep";

    public static readonly IReadOnlyList<ClimateControl> Controls =
    [
        new(Power, "main", "Ligado"),
        new(Mode, "main", "Modo"),
        new(Target, "main", "Temperatura", "C"),
        new(Fan, "air", "Vento"),
        new("fanStep", "air", "Força do Vento"),
        new("swingVertical", "air", "Sobe e Desce"),
        new("swingHorizontal", "air", "De Lado a Lado"),
        new("swirl", "air", "Vento em Volta"),
        new("forest", "air", "Vento Natural"),
        new("airGuide", "air", "Vento Guiado"),
        new("highCeiling", "air", "Teto Alto"),
        new("autoFit", "air", "Vento Ajustado"),
        new("concentration", "air", "Vento Concentrado"),
        new("manner", "air", "Vento Discreto"),
        new("longPower", "air", "Vento Longe"),
        new("energySaving", "comfort", "Econômico"),
        new("displayLight", "comfort", "Luz do Visor"),
        new(OnTimer, "time", "Ligar em"),
        new(OffTimer, "time", "Desligar em"),
        new(Sleep, "time", "Dormir"),
        new("filterLeft", "info", "Filtro", "%"),
        new("humidity", "info", "Umidade", "%"),
        new("pm1", "info", "Poeira PM1", "µg/m³"),
        new("pm25", "info", "Poeira PM2,5", "µg/m³"),
        new("pm10", "info", "Poeira PM10", "µg/m³"),
        new("fault", "info", "Defeito"),
    ];

    /// <summary>As opções de cada escolha. Sem palavra, a opção é um número: a posição dela entre as que o aparelho tem.</summary>
    private static readonly (string Control, string Id, string? Label)[] Options =
    [
        (Mode, "cool", "Frio"), (Mode, "heat", "Quente"), (Mode, "dry", "Seco"), (Mode, "fan", "Vento"), (Mode, "auto", "Auto"),
        (Fan, "auto", "Auto"), (Fan, "breeze", "Leve"), (Fan, "slow", null), (Fan, "slowLow", null), (Fan, "low", null),
        (Fan, "lowMedium", null), (Fan, "medium", null), (Fan, "mediumHigh", null), (Fan, "high", null),
    ];

    private static readonly Dictionary<string, int> Positions =
        Controls.Select((control, position) => (control.Id, position)).ToDictionary(c => c.Id, c => c.position, StringComparer.Ordinal);

    public static ClimateControl Of(string id) => Controls[PositionOf(id)];

    public static int PositionOf(string id) => Positions[id];

    public static IReadOnlyList<(string Id, string Label)> OptionsOf(ChoiceAbility choice)
    {
        var number = 0;
        var found = new List<(string, string)>();
        foreach (var (_, id, label) in Options.Where(o => o.Control == choice.Id && choice.Options.ContainsKey(o.Id)))
        {
            found.Add((id, label ?? (++number).ToString(CultureInfo.InvariantCulture)));
        }

        return found;
    }

    /// <summary>"Só no Frio e no Quente": os modos que têm temperatura.</summary>
    public static string OnlyIn(IEnumerable<string> modes)
    {
        var words = modes.Select(mode => "no " + Options.First(o => o.Control == Mode && o.Id == mode).Label).ToList();
        return "Só " + (words.Count == 1 ? words[0] : string.Join(", ", words.SkipLast(1)) + " e " + words[^1]);
    }
}

/// <param name="Place">Onde a tela desenha um controle que não conhece: <c>main</c>, <c>air</c>, <c>comfort</c>, <c>time</c> ou <c>info</c>.</param>
internal sealed record ClimateControl(string Id, string Place, string Label, string? Unit = null);
