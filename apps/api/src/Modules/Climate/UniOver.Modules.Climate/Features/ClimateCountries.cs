using System.Globalization;
using Microsoft.Net.Http.Headers;
using UniOver.Modules.Climate.Infrastructure;

namespace UniOver.Modules.Climate.Features;

/// <summary>Where the account of a person may be, when the request does not say it: nobody is asked for a country.</summary>
internal static class ClimateCountries
{
    /// <summary>The country this product is made for, and one of each other region of the maker.</summary>
    private static readonly string[] Regions = ["BR", "PT", "KR"];

    /// <summary>
    /// The countries to try, in order: the one of the browser, then one of each region. A country of the same region as Brazil comes
    /// before it and not instead of it, because a browser in English says nothing about where the account was made.
    /// </summary>
    public static IReadOnlyList<string> Of(string? acceptLanguage)
    {
        var browser = StringWithQualityHeaderValue.TryParseList([acceptLanguage ?? string.Empty], out var languages)
            ? languages.OrderByDescending(l => l.Quality ?? 1).Select(l => CountryOf(l.Value.Value)).FirstOrDefault(c => c is not null)
            : null;
        return browser is null ? Regions : [.. Regions.Prepend(browser).Distinct(StringComparer.Ordinal)];
    }

    private static string? CountryOf(string? language)
    {
        var country = language?.Split('-').Skip(1).FirstOrDefault(part => part.Length == 2)?.ToUpper(CultureInfo.InvariantCulture);
        return country is not null && ThinqRegions.Of(country) is not null ? country : null;
    }
}
