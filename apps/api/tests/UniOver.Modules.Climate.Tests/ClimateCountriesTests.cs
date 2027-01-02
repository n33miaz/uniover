using AwesomeAssertions;
using UniOver.Modules.Climate.Features;

namespace UniOver.Modules.Climate.Tests;

public class ClimateCountriesTests
{
    [Theory]
    [InlineData("pt-BR,pt;q=0.9,en-US;q=0.8", "BR PT KR")]
    [InlineData("en-US,en;q=0.9", "US BR PT KR")]
    [InlineData("en;q=0.9,de-DE;q=0.5,fr-FR;q=0.7", "FR BR PT KR")]
    [InlineData("pt-pt", "PT BR KR")]
    [InlineData("zh-Hans-SG", "SG BR PT KR")]
    [InlineData("pt", "BR PT KR")]
    [InlineData("en-ZZ", "BR PT KR")]
    [InlineData("*", "BR PT KR")]
    [InlineData(";;;", "BR PT KR")]
    [InlineData("", "BR PT KR")]
    [InlineData(null, "BR PT KR")]
    public void The_browser_comes_first_and_every_region_is_tried(string? acceptLanguage, string expected) =>
        string.Join(' ', ClimateCountries.Of(acceptLanguage)).Should().Be(expected);
}
