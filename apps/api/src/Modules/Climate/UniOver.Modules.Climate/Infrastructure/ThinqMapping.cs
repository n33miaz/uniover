using System.Text.Json;
using System.Text.Json.Nodes;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// Traduz o formato do fabricante, com os nomes de <c>devices/air_conditioner.py</c> do SDK oficial. Campo ausente ou de outro
/// tipo vira "não sei", nunca uma exceção.
/// </summary>
internal static partial class ThinqMapping
{
    private const string TemperatureResource = "temperatureInUnits";
    private const string CommonTarget = "targetTemperature";
    private const string FanResource = "airFlow";
    private const string CommonFan = "windStrength";
    private const string DetailedFan = "windStrengthDetail";
    private const string FanStep = "windStep";
    private const string AutoFan = "AUTO";
    private const string CommonTimer = "timer";
    private const string SleepTimer = "sleepTimer";
    private const string Unset = "UNSET";

    private static readonly Dictionary<string, ValueRange> NoRanges = [];

    private static readonly Dictionary<string, string> ModeNames = new(StringComparer.Ordinal)
    {
        ["COOL"] = "cool", ["HEAT"] = "heat", ["AIR_DRY"] = "dry", ["FAN"] = "fan", ["AUTO"] = "auto",
    };

    private static readonly Dictionary<string, string> FanNames = new(StringComparer.Ordinal)
    {
        [AutoFan] = "auto", ["NATURE"] = "auto", ["BREEZE"] = "breeze", ["SLOW"] = "slow", ["SLOW_LOW"] = "slowLow", ["LOW"] = "low",
        ["LOW_MID"] = "lowMedium", ["MID"] = "medium", ["MID_HIGH"] = "mediumHigh", ["HIGH"] = "high",
    };

    /// <summary>As funções de dois valores que se mudam.</summary>
    private static readonly SwitchAbility[] Switches =
    [
        new(ClimateCatalog.Power, "operation", "airConOperationMode", "POWER_ON", "POWER_OFF"),
        Direction("swingVertical", "rotateUpDown"),
        Direction("swingHorizontal", "rotateLeftRight"),
        Direction("swirl", "swirlWind"),
        Direction("forest", "forestWind"),
        Direction("airGuide", "airGuideWind"),
        Direction("highCeiling", "highCeilingWind"),
        Direction("autoFit", "autoFitWind"),
        Direction("concentration", "concentrationWind"),
        Direction("manner", "mannerWind"),
        Direction("longPower", "longPowerWind"),
        new("energySaving", "powerSave", "powerSaveEnabled", true, false),
        new("displayLight", "display", "light", "ON", "OFF"),
    ];

    /// <summary>O defeito tem dois valores como uma chave, mas só se lê.</summary>
    private static readonly SwitchAbility Fault = new("fault", "runState", "currentState", "ERROR", "NORMAL");

    private static readonly (string Id, string Resource, string Property)[] Numbers =
    [
        ("filterLeft", "filterInfo", "filterRemainPercent"),
        ("humidity", "airQualitySensor", "humidity"),
        ("pm1", "airQualitySensor", "PM1"),
        ("pm25", "airQualitySensor", "PM2"),
        ("pm10", "airQualitySensor", "PM10"),
    ];

    /// <summary>A temperatura própria de cada modo, nos aparelhos que não têm uma só para todos.</summary>
    private static readonly (string Mode, string Property)[] ModeTargets =
        [("cool", "coolTargetTemperature"), ("heat", "heatTargetTemperature"), ("auto", "autoTargetTemperature")];

    /// <summary>O que o fabricante recusou, pelo código de erro dele (<c>ThinQAPIErrorCodes</c> no SDK).</summary>
    /// <param name="listing">A chamada era a lista de aparelhos: nela, 1309 é um token sem a permissão, e não excesso de chamadas.</param>
    public static ClimateStatus StatusOf(string? code, bool listing) => code switch
    {
        // 1310 says that the address is of another region; 1304, that the terms were not accepted.
        "1309" or "1310" when listing => ClimateStatus.TokenRefused,
        "1304" when listing => ClimateStatus.TermsPending,

        // Token inválido, token inválido de novo, token desconhecido e país não atendido: só conectar de novo resolve.
        "1103" or "1218" or "1302" or "1307" => ClimateStatus.TokenRefused,
        "1222" => ClimateStatus.Offline,
        "1306" or "1309" => ClimateStatus.Busy,

        // Os códigos entre estes (2208 a 2214) são falha, demora e sincronização: não dizem que o comando não serve.
        "1220" or "2207" or "2301" or "2302" or "2303" or "2304" or "2305" => ClimateStatus.NotSupported,
        _ => ClimateStatus.Failed,
    };

    public static IReadOnlyList<ListedUnit> Units(JsonElement response) =>
        response.ValueKind != JsonValueKind.Array
            ? []
            : [.. response.EnumerateArray()
                .Where(d => Text(d, "deviceInfo", "deviceType") == "DEVICE_AIR_CONDITIONER" && Text(d, "deviceId") is { Length: > 0 and <= ClimateUnitId.MakerIdMaxLength })
                .Select(d => new ListedUnit(Text(d, "deviceId")!, Text(d, "deviceInfo", "alias") ?? Text(d, "deviceInfo", "modelName") ?? string.Empty))];

    public static ClimateProfile Profile(JsonElement response)
    {
        var property = At(response, "property");
        var modes = Options(property, "airConJobMode", "currentJobMode", ModeNames);
        var off = Timer(property, ClimateCatalog.OffTimer, CommonTimer, "Stop");
        List<ClimateAbility?> found =
        [
            Choice(ClimateCatalog.Mode, "airConJobMode", modes),
            Target(Celsius(property), modes),
            Choice(ClimateCatalog.Fan, FanResource, Fans(property)),
            Range(At(property, FanResource), FanStep) is { } steps ? new RangeAbility("fanStep", FanResource, steps, NoRanges) : null,
            Timer(property, ClimateCatalog.OnTimer, CommonTimer, "Start"),

            // Sem o temporizador comum, o de dormir faz as vezes dele, e não aparece duas vezes.
            off ?? Timer(property, ClimateCatalog.OffTimer, SleepTimer, "Stop"),
            off is null ? null : Timer(property, ClimateCatalog.Sleep, SleepTimer, "Stop"),
            Allows(At(property, Fault.Resource, Fault.Property), "r") ? new InfoAbility(Fault.Id) : null,
            .. Switches.Where(s => Writable(At(property, s.Resource, s.Property)) is var values && values.Contains(s.On) && values.Contains(s.Off)),
            .. Numbers.Where(n => Allows(At(property, n.Resource, n.Property), "r")).Select(n => new InfoAbility(n.Id)),
        ];
        return new ClimateProfile(found.OfType<ClimateAbility>());
    }

    public static ClimateState State(JsonElement response, ClimateProfile profile)
    {
        var values = new Dictionary<string, object>(StringComparer.Ordinal);
        void Tell(string id, object? value)
        {
            if (value is not null)
            {
                values[id] = value;
            }
        }

        foreach (var pair in Switches.Append(Fault))
        {
            var value = ClimateValue.Of(At(response, pair.Resource, pair.Property));
            Tell(pair.Id, pair.On.Equals(value) ? true : pair.Off.Equals(value) ? false : null);
        }

        foreach (var (id, resource, property) in Numbers)
        {
            Tell(id, Number(At(response, resource), property));
        }

        var celsius = Celsius(response);
        var mode = Name(ModeNames, Text(response, "airConJobMode", "currentJobMode"));
        var ofMode = ModeTargets.FirstOrDefault(t => t.Mode == mode).Property;
        Tell(ClimateCatalog.Mode, mode);
        Tell(ClimateCatalog.Target, Number(celsius, CommonTarget) ?? (ofMode is null ? null : Number(celsius, ofMode)));
        Tell(ClimateCatalog.Fan, Fan(response, profile));
        Tell("fanStep", Number(At(response, FanResource), FanStep));

        var sleep = MinutesTo(At(response, SleepTimer), "Stop");
        Tell(ClimateCatalog.OnTimer, MinutesTo(At(response, CommonTimer), "Start"));
        Tell(ClimateCatalog.OffTimer, MinutesTo(At(response, CommonTimer), "Stop") ?? sleep);
        Tell(ClimateCatalog.Sleep, sleep);
        return new ClimateState(Number(celsius, "currentTemperature"), values);
    }

    /// <summary>O corpo de um comando: um recurso por chamada, como o SDK faz.</summary>
    public static JsonObject Payload(ClimateOrder order)
    {
        switch (order.Ability)
        {
            case SwitchAbility pair:
                return Body(pair.Resource, (pair.Property, JsonValue.Create(order.Value is true ? pair.On : pair.Off)!));
            case ChoiceAbility choice:
                var option = choice.Options[(string)order.Value!];
                return Body(choice.Resource, (option.Property, option.Value));
            case RangeAbility range:
                var value = (range.For(order.Mode)!.Property, (JsonNode)(decimal)order.Value!);
                return range.Resource == TemperatureResource ? Body(range.Resource, value, ("unit", "C")) : Body(range.Resource, value);
            case TimerAbility timer:
                return TimerBody(timer, (int)((decimal?)order.Value ?? 0));
            default:
                throw new ArgumentOutOfRangeException(nameof(order));
        }
    }

    private static SwitchAbility Direction(string id, string property) => new(id, "windDirection", property, true, false);

    private static ChoiceAbility? Choice(string id, string resource, Dictionary<string, MakerOption> options) =>
        options.Count == 0 ? null : new ChoiceAbility(id, resource, options);

    /// <summary>O vento detalhado tem preferência quando o aparelho informa os dois, como no SDK; o automático pode só existir no comum.</summary>
    private static Dictionary<string, MakerOption> Fans(JsonElement property)
    {
        var common = Options(property, FanResource, CommonFan, FanNames);
        if (At(property, FanResource, DetailedFan).ValueKind != JsonValueKind.Object)
        {
            return common;
        }

        var detailed = Options(property, FanResource, DetailedFan, FanNames);
        if (common.TryGetValue("auto", out var auto))
        {
            detailed.TryAdd("auto", auto);
        }

        return detailed;
    }

    private static string? Fan(JsonElement response, ClimateProfile profile)
    {
        // Sem o automático na lista detalhada, só a propriedade comum diz que ele está valendo.
        var common = Text(response, FanResource, CommonFan);
        var autoIsCommon = profile.Find<ChoiceAbility>(ClimateCatalog.Fan)?.Options.GetValueOrDefault("auto")?.Property == CommonFan;
        return Name(FanNames, autoIsCommon && common == AutoFan ? common : Text(response, FanResource, DetailedFan) ?? common);
    }

    private static RangeAbility? Target(JsonElement celsius, Dictionary<string, MakerOption> modes)
    {
        var byMode = new Dictionary<string, ValueRange>(StringComparer.Ordinal);
        foreach (var (mode, name) in ModeTargets)
        {
            // Uma temperatura de um modo que o aparelho não tem não vira promessa; sem lista de modos, vale o que ele disser.
            if ((modes.Count == 0 || modes.ContainsKey(mode)) && Range(celsius, name) is { } range)
            {
                byMode[mode] = range;
            }
        }

        var any = Range(celsius, CommonTarget);
        return any is null && byMode.Count == 0 ? null : new RangeAbility(ClimateCatalog.Target, TemperatureResource, any, byMode);
    }

    private static JsonObject TimerBody(TimerAbility timer, int minutes)
    {
        if (minutes == 0 && timer.Unset)
        {
            return Body(timer.Resource, ($"relative{timer.Suffix}Timer", Unset));
        }

        var (hours, rest) = Math.DivRem(minutes, 60);

        // Os minutos vão sempre, mesmo zerados: sem eles o fabricante aceita o comando e o ignora.
        return timer.HasMinutes
            ? Body(timer.Resource, ("relativeHourTo" + timer.Suffix, hours), ("relativeMinuteTo" + timer.Suffix, rest))
            : Body(timer.Resource, ("relativeHourTo" + timer.Suffix, hours));
    }

    private static JsonObject Body(string resource, params (string Name, JsonNode Value)[] values) =>
        new() { [resource] = new JsonObject(values.Select(v => KeyValuePair.Create(v.Name, (JsonNode?)v.Value))) };

    private static TimerAbility? Timer(JsonElement property, string id, string resource, string suffix)
    {
        var hours = At(property, resource, "relativeHourTo" + suffix);
        return Allows(hours, "w")
            ? new TimerAbility(
                id,
                resource,
                suffix,
                Allows(At(property, resource, "relativeMinuteTo" + suffix), "w"),
                Number(At(hours, "value", "w"), "max"),
                Writable(At(property, resource, $"relative{suffix}Timer")).Contains(Unset))
            : null;
    }

    private static decimal? MinutesTo(JsonElement timer, string suffix)
    {
        if (Text(timer, $"relative{suffix}Timer") == Unset)
        {
            return null;
        }

        var minutes = ((Number(timer, "relativeHourTo" + suffix) ?? 0) * 60) + (Number(timer, "relativeMinuteTo" + suffix) ?? 0);
        return minutes is > 0 and <= ClimateRules.MaxTimerMinutes ? decimal.Truncate(minutes) : null;
    }

    private static ValueRange? Range(JsonElement parent, string name)
    {
        var values = At(parent, name, "value", "w");
        return Allows(At(parent, name), "w") && Number(values, "min") is { } min && Number(values, "max") is { } max
            ? new ValueRange(name, min, max, Number(values, "step") is { } step and > 0 ? step : 1)
            : null;
    }

    private static JsonElement Celsius(JsonElement parent)
    {
        var units = At(parent, TemperatureResource);
        return units.ValueKind == JsonValueKind.Array ? units.EnumerateArray().FirstOrDefault(u => Text(u, "unit") == "C") : default;
    }

    /// <summary>As opções que o aparelho aceita e esta API conhece, na ordem dele.</summary>
    private static Dictionary<string, MakerOption> Options(JsonElement parent, string resource, string property, Dictionary<string, string> names)
    {
        var found = new Dictionary<string, MakerOption>(StringComparer.Ordinal);
        foreach (var value in Writable(At(parent, resource, property)).OfType<string>())
        {
            if (names.TryGetValue(value, out var name))
            {
                // Dois valores com o mesmo nome (AUTO e NATURE): vale o primeiro que o aparelho informa.
                found.TryAdd(name, new MakerOption(property, value));
            }
        }

        return found;
    }

    private static string? Name(Dictionary<string, string> names, string? value) => value is null ? null : names.GetValueOrDefault(value);

    /// <param name="access"><c>r</c> para ler, <c>w</c> para gravar.</param>
    private static bool Allows(JsonElement property, string access) =>
        At(property, "mode") is { ValueKind: JsonValueKind.Array } mode
        && mode.EnumerateArray().Any(m => m.ValueKind == JsonValueKind.String && m.ValueEquals(access));

    private static List<object?> Writable(JsonElement property) =>
        Allows(property, "w") && At(property, "value", "w") is { ValueKind: JsonValueKind.Array } values
            ? [.. values.EnumerateArray().Select(ClimateValue.Of)]
            : [];

    private static JsonElement At(JsonElement element, params ReadOnlySpan<string> path)
    {
        foreach (var name in path)
        {
            if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out element))
            {
                return default;
            }
        }

        return element;
    }

    private static string? Text(JsonElement element, params ReadOnlySpan<string> path) =>
        At(element, path) is { ValueKind: JsonValueKind.String } found ? found.GetString() : null;

    private static decimal? Number(JsonElement element, string name) =>
        At(element, name) is { ValueKind: JsonValueKind.Number } found && found.TryGetDecimal(out var number) ? number : null;
}
