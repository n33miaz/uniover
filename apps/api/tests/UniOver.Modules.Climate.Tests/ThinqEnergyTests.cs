using System.Text.Json;
using AwesomeAssertions;
using UniOver.Modules.Climate.Infrastructure;

namespace UniOver.Modules.Climate.Tests;

public class ThinqEnergyTests
{
    private static readonly DateOnly From = new(2027, 2, 27);
    private static readonly DateOnly Until = new(2027, 3, 1);

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement;

    private static IReadOnlyDictionary<DateOnly, decimal> Days(string lines) =>
        ThinqMapping.EnergyByDay(Json($$"""{ "result": { "dataList": {{lines}} } }"""), From, Until);

    [Theory]
    [InlineData("""{ "result": { "property": ["energyUsage"] } }""", true)]
    [InlineData("""{ "result": { "property": ["other", 1] } }""", false)]
    [InlineData("""{ "result": {} }""", false)]
    [InlineData("""{ "result": { "property": "energyUsage" } }""", false)]
    [InlineData("[]", false)]
    public void Only_a_profile_that_lists_the_usage_counts_energy(string profile, bool counts) =>
        ThinqMapping.CountsEnergy(Json(profile)).Should().Be(counts);

    [Fact]
    public void Hours_and_repeated_lines_add_up_in_their_day() =>
        Days("""
            [{ "energyUsage": 80.0, "usedDate": "2027022808" }, { "energyUsage": 70.5, "usedDate": "2027022809" },
             { "energyUsage": 1, "usedDate": "20270301" }, { "energyUsage": 0, "usedDate": "20270227" }]
            """).Should().BeEquivalentTo(new Dictionary<DateOnly, decimal> { [new(2027, 2, 28)] = 150.5m, [Until] = 1, [From] = 0 });

    [Theory]
    [InlineData("""{ "energyUsage": 5, "usedDate": "202703" }""")]
    [InlineData("""{ "energyUsage": 5, "usedDate": "20270229" }""")]
    [InlineData("""{ "energyUsage": 5, "usedDate": "20270226" }""")]
    [InlineData("""{ "energyUsage": 5, "usedDate": "20270302" }""")]
    [InlineData("""{ "energyUsage": 5, "usedDate": 20270301 }""")]
    [InlineData("""{ "energyUsage": -5, "usedDate": "20270301" }""")]
    [InlineData("""{ "energyUsage": 1e12, "usedDate": "20270301" }""")]
    [InlineData("""{ "energyUsage": "5", "usedDate": "20270301" }""")]
    [InlineData("""{ "usedDate": "20270301" }""")]
    [InlineData("7")]
    public void A_line_that_is_not_a_day_of_the_question_is_ignored(string line) => Days($"[{line}]").Should().BeEmpty();

    [Theory]
    [InlineData("1305", ClimateStatus.NotAllowed)]
    [InlineData("1309", ClimateStatus.NotAllowed)]
    [InlineData("1220", ClimateStatus.NotSupported)]
    [InlineData("1306", ClimateStatus.Busy)]
    [InlineData("1103", ClimateStatus.TokenRefused)]
    [InlineData(null, ClimateStatus.Failed)]
    public void The_refusal_of_the_energy_has_its_own_meaning(string? code, object status) =>
        ThinqMapping.EnergyStatusOf(code).Should().Be((ClimateStatus)status);
}
