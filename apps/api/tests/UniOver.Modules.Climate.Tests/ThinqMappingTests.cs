using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Climate.Infrastructure;

namespace UniOver.Modules.Climate.Tests;

public class ThinqMappingTests
{
    /// <summary>
    /// O formato do perfil de um aparelho que só tem a temperatura de resfriar para gravar, como o de exemplo da integração oficial do
    /// Home Assistant (tests/components/lg_thinq/fixtures/air_conditioner).
    /// </summary>
    private const string CoolOnly = """
        {
          "property": {
            "airConJobMode": { "currentJobMode": { "mode": ["r", "w"], "type": "enum", "value": { "r": ["AIR_CLEAN", "COOL", "AIR_DRY"], "w": ["AIR_CLEAN", "COOL", "AIR_DRY"] } } },
            "airFlow": { "windStrength": { "mode": ["r", "w"], "type": "enum", "value": { "r": ["LOW", "MID", "HIGH", "AUTO"], "w": ["LOW", "MID", "HIGH", "AUTO"] } } },
            "operation": { "airConOperationMode": { "mode": ["r", "w"], "type": "enum", "value": { "r": ["POWER_ON", "POWER_OFF"], "w": ["POWER_ON", "POWER_OFF"] } } },
            "temperatureInUnits": [
              {
                "currentTemperature": { "type": "number", "mode": ["r"] },
                "targetTemperature": { "type": "number", "mode": ["r"] },
                "coolTargetTemperature": { "type": "range", "mode": ["w"], "value": { "w": { "max": 30, "min": 18, "step": 1 } } },
                "unit": "C"
              },
              { "coolTargetTemperature": { "type": "range", "mode": ["w"], "value": { "w": { "max": 86, "min": 64, "step": 2 } } }, "unit": "F" }
            ],
            "timer": {
              "relativeHourToStop": { "mode": ["r", "w"], "type": "number" },
              "relativeMinuteToStop": { "mode": ["r", "w"], "type": "number" }
            }
          }
        }
        """;

    private static JsonElement Json(string text) => JsonDocument.Parse(text).RootElement;

    private static ClimateProfile Profile(string property) => ThinqMapping.Profile(Json($$"""{ "property": {{property}} }"""));

    private static string Payload(ClimateProfile profile, ClimateOrder order) => ThinqMapping.Payload(profile, order).ToJsonString();

    [Fact]
    public void The_temperature_of_a_single_mode_is_offered_only_in_that_mode()
    {
        var profile = ThinqMapping.Profile(Json(CoolOnly));

        profile.Power.Should().BeTrue();
        profile.Modes.Keys.Should().Equal("cool", "dry");
        profile.Fans.Keys.Should().Equal("low", "medium", "high", "auto");
        profile.TargetFor("cool").Should().Be(new TargetRange("coolTargetTemperature", 18, 30, 1));
        profile.TargetFor("dry").Should().BeNull();
        profile.TargetFor(null).Should().BeNull();
        Payload(profile, new ClimateOrder.Target(profile.TargetFor("cool")!, 22))
            .Should().Be("""{"temperatureInUnits":{"coolTargetTemperature":22,"unit":"C"}}""");
    }

    [Fact]
    public void The_target_is_checked_against_the_mode_being_asked_for()
    {
        var profile = ThinqMapping.Profile(Json(CoolOnly));
        var dry = ClimateState.Unknown with { Mode = "dry" };

        ClimateRules.Plan(profile, dry, null, null, 22, null).Should().BeNull("o aparelho não tem temperatura neste modo");
        ClimateRules.Plan(profile, dry, null, "cool", 22, null).Should().HaveCount(2);
    }

    [Fact]
    public void Power_on_goes_first_and_power_off_goes_last()
    {
        var profile = ThinqMapping.Profile(Json(CoolOnly));

        ClimateRules.Plan(profile, ClimateState.Unknown, true, "cool", null, "low")![0].Should().Be(new ClimateOrder.Power(true));
        ClimateRules.Plan(profile, ClimateState.Unknown, false, "cool", null, "low")![^1].Should().Be(new ClimateOrder.Power(false));
    }

    [Fact]
    public void An_empty_or_strange_profile_offers_nothing_and_does_not_throw()
    {
        foreach (var text in new[] { "null", "[]", "{}", """{ "property": 3 }""", """{ "property": { "temperatureInUnits": [3], "airFlow": [], "timer": "x" } }""" })
        {
            var profile = ThinqMapping.Profile(Json(text));

            profile.Power.Should().BeFalse();
            profile.Modes.Should().BeEmpty();
            profile.Fans.Should().BeEmpty();
            profile.Target.Should().BeNull();
            profile.OffTimer.Should().BeNull();
            ThinqMapping.State(Json(text)).Should().Be(ClimateState.Unknown);
            ThinqMapping.Units(Json(text)).Should().BeEmpty();
        }
    }

    [Fact]
    public void The_state_says_null_for_what_the_unit_does_not_tell()
    {
        ThinqMapping.State(Json("""
            {
              "airConJobMode": { "currentJobMode": "AIR_CLEAN" },
              "airFlow": { "windStrength": "POWER" },
              "operation": { "airConOperationMode": "POWER_OFF" },
              "temperatureInUnits": [{ "currentTemperature": 77, "targetTemperature": 66, "unit": "F" }]
            }
            """)).Should().Be(new ClimateState(false, null, null, null, null, null));
        ThinqMapping.State(Json("""
            {
              "airConJobMode": { "currentJobMode": "HEAT" },
              "operation": { "airConOperationMode": "POWER_ON" },
              "temperatureInUnits": [{ "currentTemperature": 19.5, "heatTargetTemperature": 24, "unit": "C" }]
            }
            """)).Should().Be(new ClimateState(true, "heat", 24, 19.5m, null, null));
    }

    [Theory]
    [InlineData("""{ "timer": { "relativeHourToStop": 1, "relativeMinuteToStop": 30, "relativeStopTimer": "SET" } }""", 90)]
    [InlineData("""{ "timer": { "relativeHourToStop": 1, "relativeStopTimer": "UNSET" } }""", null)]
    [InlineData("""{ "timer": { "relativeHourToStop": 0, "relativeMinuteToStop": 0 } }""", null)]
    [InlineData("""{ "timer": { "relativeStopTimer": "UNSET" }, "sleepTimer": { "relativeHourToStop": 2 } }""", 120)]
    [InlineData("""{ "timer": { "relativeHourToStop": -1 } }""", null)]
    public void The_off_timer_is_read_in_minutes(string state, int? minutes) =>
        ThinqMapping.State(Json(state)).OffInMinutes.Should().Be(minutes);

    [Fact]
    public void The_off_timer_follows_what_the_unit_accepts()
    {
        const string hours = """{ "mode": ["w"], "type": "range", "value": { "w": { "min": 1, "max": 7, "step": 1 } } }""";
        var full = ThinqMapping.Profile(Json(CoolOnly));
        var sleep = Profile($$"""{ "sleepTimer": { "relativeHourToStop": {{hours}}, "relativeStopTimer": { "mode": ["r", "w"], "value": { "w": ["UNSET"] } } } }""");

        Payload(full, new ClimateOrder.OffIn(90)).Should().Be("""{"timer":{"relativeHourToStop":1,"relativeMinuteToStop":30}}""");
        Payload(full, new ClimateOrder.OffIn(120))
            .Should().Be("""{"timer":{"relativeHourToStop":2,"relativeMinuteToStop":0}}""", "sem os minutos o fabricante aceita e ignora");
        Payload(full, new ClimateOrder.OffIn(0)).Should().Be("""{"timer":{"relativeHourToStop":0,"relativeMinuteToStop":0}}""");
        ClimateRules.PlanOffTimer(sleep, 420).Should().NotBeNull();
        ClimateRules.PlanOffTimer(sleep, 480).Should().BeNull("passa das horas do aparelho");
        ClimateRules.PlanOffTimer(sleep, 90).Should().BeNull("o aparelho só conta horas cheias");
        Payload(sleep, new ClimateOrder.OffIn(0)).Should().Be("""{"sleepTimer":{"relativeStopTimer":"UNSET"}}""");
        ClimateRules.PlanOffTimer(Profile("{}"), 60).Should().BeNull();
    }

    [Fact]
    public void The_detailed_wind_is_preferred_when_the_unit_has_both()
    {
        const string values = """{ "mode": ["w"], "value": { "w": ["LOW", "SLOW"] } }""";
        var profile = Profile($$"""{ "airFlow": { "windStrength": {{values}}, "windStrengthDetail": {{values}} } }""");

        profile.Fans.Keys.Should().Equal("low");
        JsonNode.Parse(Payload(profile, new ClimateOrder.Fan("low")))!["airFlow"]!["windStrengthDetail"]!.GetValue<string>().Should().Be("LOW");
    }

    [Theory]
    [InlineData("NATURE", "NATURE")]
    [InlineData("AUTO\", \"NATURE", "AUTO")]
    public void The_natural_wind_is_the_automatic_one_unless_the_unit_has_both(string winds, string sent)
    {
        var profile = Profile($$"""{ "airFlow": { "windStrengthDetail": { "mode": ["w"], "value": { "w": ["{{winds}}"] } } } }""");

        profile.Fans.Should().Equal(new Dictionary<string, string> { ["auto"] = sent });
        ThinqMapping.State(Json("""{ "airFlow": { "windStrengthDetail": "NATURE" } }""")).Fan.Should().Be("auto");
    }

    [Theory]
    [InlineData("1103", nameof(ClimateStatus.TokenRefused))]
    [InlineData("1218", nameof(ClimateStatus.TokenRefused))]
    [InlineData("1307", nameof(ClimateStatus.TokenRefused))]
    [InlineData("1222", nameof(ClimateStatus.Offline))]
    [InlineData("1306", nameof(ClimateStatus.Busy))]
    [InlineData("1309", nameof(ClimateStatus.Busy))]
    [InlineData("2207", nameof(ClimateStatus.NotSupported))]
    [InlineData("2301", nameof(ClimateStatus.NotSupported))]
    [InlineData("2305", nameof(ClimateStatus.NotSupported))]
    [InlineData("2209", nameof(ClimateStatus.Failed))]
    [InlineData("2000", nameof(ClimateStatus.Failed))]
    [InlineData(null, nameof(ClimateStatus.Failed))]
    public void Each_code_of_the_maker_has_one_meaning(string? code, string status) =>
        ThinqMapping.StatusOf(code).ToString().Should().Be(status);

    [Theory]
    [InlineData("BR", "aic")]
    [InlineData("US", "aic")]
    [InlineData("KR", "kic")]
    [InlineData("PT", "eic")]
    [InlineData("ZZ", null)]
    [InlineData("br", null)]
    public void Each_country_has_its_region(string country, string? region) => ThinqRegions.Of(country).Should().Be(region);
}
