using System.Collections.Frozen;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// A região da nuvem de cada país que o fabricante atende, conferida em 27/12/2026 em <c>country.py</c> do SDK oficial
/// (https://github.com/thinq-connect/pythinqconnect).
/// </summary>
internal static class ThinqRegions
{
    private static readonly FrozenDictionary<string, string> ByCountry = new (string Region, string Countries)[]
    {
        ("kic", "AU BD CN HK ID IN JP KH KR LA LK MM MY NP NZ PH SG TH TW VN"),
        ("aic", "AG AR AW BB BO BR BS BZ CA CL CO CR CU DM DO EC GD GT GY HN HT JM KN LC MX NI PA PE PR PY SR SV TT US UY VC VE"),
        ("eic", "AE AF AL AM AO AT AZ BA BE BF BG BH BJ BY CD CF CG CH CI CM CV CY CZ DE DJ DK DZ EE EG ES ET FI FR GA GB GE GH GM GN GQ GR "
            + "HR HU IE IL IQ IR IS IT JO KE KG KW KZ LB LR LT LU LV LY MA MD ME MK ML MR MT MU MW NE NG NL NO OM PK PL PS PT QA RO RS RU RW "
            + "SA SD SE SI SK SL SN SO ST SY TD TG TN TR TZ UA UG UZ XK YE ZA ZM"),
    }
    .SelectMany(r => r.Countries.Split(' ').Select(country => KeyValuePair.Create(country, r.Region)))
    .ToFrozenDictionary(StringComparer.Ordinal);

    public static string? Of(string country) => ByCountry.GetValueOrDefault(country);
}
