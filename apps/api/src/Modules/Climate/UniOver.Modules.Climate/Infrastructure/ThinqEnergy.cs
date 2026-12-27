using System.Globalization;
using System.Text.Json;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>Quem conta o consumo dos aparelhos. Como em <see cref="IClimateProvider"/>, uma falha é só um estado.</summary>
internal interface IClimateEnergyProvider
{
    /// <summary>Se o aparelho conta o próprio consumo; só vale quando o estado é <see cref="ClimateStatus.Ok"/>.</summary>
    Task<(ClimateStatus Status, bool Counts)> CountsEnergyAsync(ClimateAccount account, string makerId, CancellationToken cancellationToken);

    /// <summary>Os Wh de cada dia do intervalo, com os dois extremos. Um dia que o fabricante não informa fica de fora.</summary>
    Task<ClimateFetch<IReadOnlyDictionary<DateOnly, decimal>>> UsageAsync(
        ClimateAccount account, string makerId, DateOnly from, DateOnly until, CancellationToken cancellationToken);
}

internal sealed partial class ThinqClimateProvider : IClimateEnergyProvider
{
    public async Task<(ClimateStatus Status, bool Counts)> CountsEnergyAsync(
        ClimateAccount account, string makerId, CancellationToken cancellationToken)
    {
        var (status, response) = await CallAsync(
            account, HttpMethod.Get, Device("energy/", makerId, "profile"), null, cancellationToken, ThinqMapping.EnergyStatusOf);
        return status == ClimateStatus.NotSupported ? (ClimateStatus.Ok, false) : (status, ThinqMapping.CountsEnergy(response));
    }

    public async Task<ClimateFetch<IReadOnlyDictionary<DateOnly, decimal>>> UsageAsync(
        ClimateAccount account, string makerId, DateOnly from, DateOnly until, CancellationToken cancellationToken)
    {
        var path = Device("energy/", makerId, string.Create(
            CultureInfo.InvariantCulture, $"usage?property=energyUsage&period=DAILY&startDate={from:yyyyMMdd}&endDate={until:yyyyMMdd}"));
        var (status, response) = await CallAsync(account, HttpMethod.Get, path, null, cancellationToken, ThinqMapping.EnergyStatusOf);
        return new(status, status == ClimateStatus.Ok ? ThinqMapping.EnergyByDay(response, from, until) : null);
    }
}

internal static partial class ThinqMapping
{
    private const string EnergyUsage = "energyUsage";
    private const int MaxLineWh = 1_000_000;

    /// <summary>O consumo tem uma permissão própria no token: sem ela o fabricante recusa só estas chamadas.</summary>
    public static ClimateStatus EnergyStatusOf(string? code) => code switch
    {
        "1305" or "1309" => ClimateStatus.NotAllowed,

        // Modelo, função ou tipo de aparelho que não informa o consumo.
        "1219" or "1220" or "1221" or "2101" or "2201" or "2202" => ClimateStatus.NotSupported,
        _ => StatusOf(code, listing: false),
    };

    public static bool CountsEnergy(JsonElement response) =>
        At(response, "result", "property") is { ValueKind: JsonValueKind.Array } properties
        && properties.EnumerateArray().Any(p => p.ValueKind == JsonValueKind.String && p.ValueEquals(EnergyUsage));

    /// <summary>A data vem como <c>20270309</c> ou com a hora no fim (<c>2027030908</c>): as horas somam no dia delas.</summary>
    public static IReadOnlyDictionary<DateOnly, decimal> EnergyByDay(JsonElement response, DateOnly from, DateOnly until)
    {
        var days = new Dictionary<DateOnly, decimal>();
        if (At(response, "result", "dataList") is { ValueKind: JsonValueKind.Array } lines)
        {
            foreach (var line in lines.EnumerateArray())
            {
                if (Text(line, "usedDate") is { Length: 8 or 10 } date
                    && DateOnly.TryParseExact(date.AsSpan(0, 8), "yyyyMMdd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day)
                    && day >= from && day <= until
                    && Number(line, EnergyUsage) is { } wh and >= 0 and <= MaxLineWh)
                {
                    days[day] = days.GetValueOrDefault(day) + wh;
                }
            }
        }

        return days;
    }
}
