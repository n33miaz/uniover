using System.Text.Json;
using System.Text.Json.Nodes;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// Traduz o formato do fabricante, com os nomes de <c>devices/air_conditioner.py</c> do SDK oficial. Campo ausente ou de outro
/// tipo vira "não sei", nunca uma exceção.
/// </summary>
internal static class ThinqMapping
{
    private const string TemperatureResource = "temperatureInUnits";
    private const string CommonTarget = "targetTemperature";
    private const string PowerOn = "POWER_ON";
    private const string PowerOff = "POWER_OFF";
    private const string Unset = "UNSET";

    private static readonly Dictionary<string, string> ModeNames = new(StringComparer.Ordinal)
    {
        ["COOL"] = "cool", ["HEAT"] = "heat", ["AIR_DRY"] = "dry", ["FAN"] = "fan", ["AUTO"] = "auto",
    };

    private static readonly Dictionary<string, string> FanNames = new(StringComparer.Ordinal)
    {
        ["AUTO"] = "auto", ["NATURE"] = "auto", ["LOW"] = "low", ["MID"] = "medium", ["HIGH"] = "high",
    };

    /// <summary>A temperatura própria de cada modo, nos aparelhos que não têm uma só para todos.</summary>
    private static readonly (string Mode, string Property)[] ModeTargets =
        [("cool", "coolTargetTemperature"), ("heat", "heatTargetTemperature"), ("auto", "autoTargetTemperature")];

    /// <summary>O temporizador comum e, na falta dele, o de dormir.</summary>
    private static readonly string[] TimerResources = ["timer", "sleepTimer"];

    /// <summary>O que o fabricante recusou, pelo código de erro dele (<c>ThinQAPIErrorCodes</c> no SDK).</summary>
    public static ClimateStatus StatusOf(string? code) => code switch
    {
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
        var celsius = Celsius(property);
        var byMode = new Dictionary<string, TargetRange>(StringComparer.Ordinal);
        foreach (var (mode, name) in ModeTargets)
        {
            if (Range(celsius, name) is { } range)
            {
                byMode[mode] = range;
            }
        }

        // O detalhado tem preferência quando o aparelho informa os dois, como no SDK.
        var fanProperty = At(property, "airFlow", "windStrengthDetail").ValueKind == JsonValueKind.Object ? "windStrengthDetail" : "windStrength";
        var power = Writable(At(property, "operation", "airConOperationMode"));
        return new ClimateProfile(
            power.Contains(PowerOn) && power.Contains(PowerOff),
            Names(Writable(At(property, "airConJobMode", "currentJobMode")), ModeNames),
            Names(Writable(At(property, "airFlow", fanProperty)), FanNames),
            fanProperty,
            Range(celsius, CommonTarget),
            byMode,
            Timer(property));
    }

    public static ClimateState State(JsonElement response)
    {
        var celsius = Celsius(response);
        var mode = Name(ModeNames, Text(response, "airConJobMode", "currentJobMode"));
        var ofMode = ModeTargets.FirstOrDefault(t => t.Mode == mode).Property;
        return new ClimateState(
            Text(response, "operation", "airConOperationMode") == PowerOn,
            mode,
            Number(celsius, CommonTarget) ?? (ofMode is null ? null : Number(celsius, ofMode)),
            Number(celsius, "currentTemperature"),
            Name(FanNames, Text(response, "airFlow", "windStrengthDetail") ?? Text(response, "airFlow", "windStrength")),
            TimerResources.Select(resource => OffIn(At(response, resource))).FirstOrDefault(minutes => minutes is not null));
    }

    /// <summary>O corpo de um comando: um recurso por chamada, como o SDK faz.</summary>
    public static JsonObject Payload(ClimateProfile profile, ClimateOrder order) => order switch
    {
        ClimateOrder.Power power => Body("operation", ("airConOperationMode", power.On ? PowerOn : PowerOff)),
        ClimateOrder.Mode mode => Body("airConJobMode", ("currentJobMode", profile.Modes[mode.Value])),
        ClimateOrder.Target target => Body(TemperatureResource, (target.Range.Property, target.Value), ("unit", "C")),
        ClimateOrder.Fan fan => Body("airFlow", (profile.FanProperty, profile.Fans[fan.Value])),
        ClimateOrder.OffIn off => TimerBody(profile.OffTimer!, off.Minutes),
        _ => throw new ArgumentOutOfRangeException(nameof(order)),
    };

    private static JsonObject TimerBody(OffTimer timer, int minutes)
    {
        if (minutes == 0 && timer.Unset)
        {
            return Body(timer.Resource, ("relativeStopTimer", Unset));
        }

        var (hours, rest) = Math.DivRem(minutes, 60);

        // Os minutos vão sempre, mesmo zerados: sem eles o fabricante aceita o comando e o ignora.
        return timer.HasMinutes
            ? Body(timer.Resource, ("relativeHourToStop", hours), ("relativeMinuteToStop", rest))
            : Body(timer.Resource, ("relativeHourToStop", hours));
    }

    private static JsonObject Body(string resource, params (string Name, JsonNode Value)[] values) =>
        new() { [resource] = new JsonObject(values.Select(v => KeyValuePair.Create(v.Name, (JsonNode?)v.Value))) };

    private static OffTimer? Timer(JsonElement property)
    {
        foreach (var resource in TimerResources)
        {
            var hours = At(property, resource, "relativeHourToStop");
            if (IsWritable(hours))
            {
                return new OffTimer(
                    resource,
                    IsWritable(At(property, resource, "relativeMinuteToStop")),
                    Number(At(hours, "value", "w"), "max"),
                    Writable(At(property, resource, "relativeStopTimer")).Contains(Unset));
            }
        }

        return null;
    }

    private static int? OffIn(JsonElement timer)
    {
        if (Text(timer, "relativeStopTimer") == Unset)
        {
            return null;
        }

        var minutes = ((Number(timer, "relativeHourToStop") ?? 0) * 60) + (Number(timer, "relativeMinuteToStop") ?? 0);
        return minutes is > 0 and <= ClimateRules.MaxOffTimerMinutes ? (int)minutes : null;
    }

    private static TargetRange? Range(JsonElement celsius, string name)
    {
        var values = At(celsius, name, "value", "w");
        return IsWritable(At(celsius, name)) && Number(values, "min") is { } min && Number(values, "max") is { } max
            ? new TargetRange(name, min, max, Number(values, "step") is { } step and > 0 ? step : 1)
            : null;
    }

    private static JsonElement Celsius(JsonElement parent)
    {
        var units = At(parent, TemperatureResource);
        return units.ValueKind == JsonValueKind.Array ? units.EnumerateArray().FirstOrDefault(u => Text(u, "unit") == "C") : default;
    }

    private static Dictionary<string, string> Names(IEnumerable<string> makerValues, Dictionary<string, string> names)
    {
        var found = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var value in makerValues)
        {
            if (names.TryGetValue(value, out var name))
            {
                // Dois valores com o mesmo nome (AUTO e NATURE): vale o primeiro que o aparelho informa.
                found.TryAdd(name, value);
            }
        }

        return found;
    }

    private static string? Name(Dictionary<string, string> names, string? value) => value is null ? null : names.GetValueOrDefault(value);

    private static bool IsWritable(JsonElement property) =>
        At(property, "mode") is { ValueKind: JsonValueKind.Array } mode
        && mode.EnumerateArray().Any(m => m.ValueKind == JsonValueKind.String && m.ValueEquals("w"));

    private static List<string> Writable(JsonElement property) =>
        IsWritable(property) && At(property, "value", "w") is { ValueKind: JsonValueKind.Array } values
            ? [.. values.EnumerateArray().Where(v => v.ValueKind == JsonValueKind.String).Select(v => v.GetString()!)]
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
