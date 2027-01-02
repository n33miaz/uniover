using System.Text.Json;
using AwesomeAssertions;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Climate.Features;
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

    private static ClimateState State(string text, ClimateProfile? profile = null) => ThinqMapping.State(Json(text), profile ?? new ClimateProfile([]));

    /// <summary>Os comandos de um pedido, como vão para o fabricante; nulo quando ele é recusado.</summary>
    private static string[]? Sent(ClimateProfile profile, ClimateState state, params (string Id, object? Value)[] changes) =>
        ClimateRules.Plan(profile, state, changes.ToDictionary(c => c.Id, c => c.Value))?.Select(o => ThinqMapping.Payload(o).ToJsonString()).ToArray();

    private static IEnumerable<string>? Options(ClimateProfile profile, string id) => profile.Find<ChoiceAbility>(id)?.Options.Keys;

    private static ClimateState In(string mode) => new(null, new Dictionary<string, object> { ["mode"] = mode });

    private static string Writable(string values) => $$"""{ "mode": ["r", "w"], "value": { "w": [{{values}}] } }""";

    [Fact]
    public void The_temperature_of_a_single_mode_is_offered_only_in_that_mode()
    {
        var profile = ThinqMapping.Profile(Json(CoolOnly));

        profile.Find<SwitchAbility>("power").Should().NotBeNull();
        Options(profile, "mode").Should().Equal("cool", "dry");
        Options(profile, "fan").Should().Equal("low", "medium", "high", "auto");
        var target = profile.Find<RangeAbility>("target")!;
        target.For("cool").Should().Be(new ValueRange("coolTargetTemperature", 18, 30, 1));
        target.For("dry").Should().BeNull();
        target.For(null).Should().BeNull();
        Sent(profile, In("cool"), ("target", 22m)).Should().Equal("""{"temperatureInUnits":{"coolTargetTemperature":22,"unit":"C"}}""");
    }

    [Fact]
    public void The_target_is_checked_against_the_mode_being_asked_for()
    {
        var profile = ThinqMapping.Profile(Json(CoolOnly));

        Sent(profile, In("dry"), ("target", 22m)).Should().BeNull("o aparelho não tem temperatura neste modo");
        Sent(profile, In("dry"), ("mode", "cool"), ("target", 22m)).Should().HaveCount(2);
        Sent(profile, In("cool"), ("mode", "dry"), ("target", 22m)).Should().BeNull();
    }

    [Fact]
    public void Power_on_goes_first_and_power_off_goes_last()
    {
        var profile = ThinqMapping.Profile(Json(CoolOnly));

        Sent(profile, ClimateState.Unknown, ("fan", "low"), ("mode", "cool"), ("power", true))![0].Should().Contain("POWER_ON");
        Sent(profile, ClimateState.Unknown, ("power", false), ("fan", "low"), ("mode", "cool"))![^1].Should().Contain("POWER_OFF");
    }

    [Fact]
    public void An_empty_or_strange_profile_offers_nothing_and_does_not_throw()
    {
        foreach (var text in new[] { "null", "[]", "{}", """{ "property": 3 }""", """{ "property": { "temperatureInUnits": [3], "airFlow": [], "timer": "x" } }""" })
        {
            ThinqMapping.Profile(Json(text)).Abilities.Should().BeEmpty();
            State(text).Should().BeEquivalentTo(ClimateState.Unknown);
            ThinqMapping.Units(Json(text)).Should().BeEmpty();
        }
    }

    [Fact]
    public void The_state_says_nothing_of_what_the_unit_does_not_tell()
    {
        var unknown = State("""
            {
              "airConJobMode": { "currentJobMode": "AIR_CLEAN" },
              "airFlow": { "windStrength": "POWER" },
              "operation": { "airConOperationMode": "POWER_OFF" },
              "runState": { "currentState": "UNHEARD_OF" },
              "temperatureInUnits": [{ "currentTemperature": 77, "targetTemperature": 66, "unit": "F" }]
            }
            """);
        unknown.Current.Should().BeNull();
        unknown.Values.Should().Equal(new Dictionary<string, object> { ["power"] = false });

        var heating = State("""
            {
              "airConJobMode": { "currentJobMode": "HEAT" },
              "operation": { "airConOperationMode": "POWER_ON" },
              "temperatureInUnits": [{ "currentTemperature": 19.5, "heatTargetTemperature": 24, "unit": "C" }]
            }
            """);
        heating.Current.Should().Be(19.5m);
        heating.Values.Should().BeEquivalentTo(new Dictionary<string, object> { ["power"] = true, ["mode"] = "heat", ["target"] = 24m });
    }

    [Theory]
    [InlineData("""{ "timer": { "relativeHourToStop": 1, "relativeMinuteToStop": 30, "relativeStopTimer": "SET" } }""", 90)]
    [InlineData("""{ "timer": { "relativeHourToStop": 1, "relativeStopTimer": "UNSET" } }""", null)]
    [InlineData("""{ "timer": { "relativeHourToStop": 0, "relativeMinuteToStop": 0 } }""", null)]
    [InlineData("""{ "timer": { "relativeStopTimer": "UNSET" }, "sleepTimer": { "relativeHourToStop": 2 } }""", 120)]
    [InlineData("""{ "timer": { "relativeHourToStop": -1 } }""", null)]
    public void The_off_timer_is_read_in_minutes(string state, int? minutes) =>
        State(state)["offTimer"].Should().Be((decimal?)minutes);

    [Fact]
    public void The_off_timer_follows_what_the_unit_accepts()
    {
        const string hours = """{ "mode": ["w"], "type": "range", "value": { "w": { "min": 1, "max": 7, "step": 1 } } }""";
        var full = ThinqMapping.Profile(Json(CoolOnly));
        var sleep = Profile($$"""{ "sleepTimer": { "relativeHourToStop": {{hours}}, "relativeStopTimer": { "mode": ["r", "w"], "value": { "w": ["UNSET"] } } } }""");

        static decimal? Step(ClimateProfile profile) =>
            ClimateControlResponse.From(profile.Find<TimerAbility>("offTimer")!, ClimateState.Unknown).Step;
        string[]? Off(ClimateProfile profile, decimal? minutes) => Sent(profile, ClimateState.Unknown, ("offTimer", minutes));

        Off(full, 90).Should().Equal("""{"timer":{"relativeHourToStop":1,"relativeMinuteToStop":30}}""");
        Off(full, 120).Should().Equal(["""{"timer":{"relativeHourToStop":2,"relativeMinuteToStop":0}}"""], "sem os minutos o fabricante aceita e ignora");
        Off(full, null).Should().Equal("""{"timer":{"relativeHourToStop":0,"relativeMinuteToStop":0}}""");
        Off(sleep, 420).Should().Equal("""{"sleepTimer":{"relativeHourToStop":7}}""");
        Off(sleep, 480).Should().BeNull("passa das horas do aparelho");
        Off(sleep, 90).Should().BeNull("o aparelho só conta horas cheias");
        Off(sleep, null).Should().Equal("""{"sleepTimer":{"relativeStopTimer":"UNSET"}}""");
        Off(Profile("{}"), 60).Should().BeNull();
        sleep.Find<TimerAbility>("offTimer")!.Max.Should().Be(420);
        Step(sleep).Should().Be(60, "a tela precisa saber que este aparelho só conta horas cheias");
        Step(full).Should().BeNull();
        sleep.Find<TimerAbility>("sleep").Should().BeNull("o mesmo temporizador não aparece duas vezes");
    }

    [Fact]
    public void The_timer_to_turn_on_is_accepted_with_the_unit_off_and_the_one_to_sleep_is_not()
    {
        const string start = """{ "mode": ["r", "w"], "type": "number" }""";
        var profile = Profile($$"""
            {
              "timer": { "relativeHourToStart": {{start}}, "relativeMinuteToStart": {{start}}, "relativeHourToStop": {{start}} },
              "sleepTimer": { "relativeHourToStop": {{start}} }
            }
            """);
        var off = State("""{ "operation": { "airConOperationMode": "POWER_OFF" }, "timer": { "relativeHourToStart": 2 }, "sleepTimer": { "relativeHourToStop": 3 } }""");

        off.Values.Should().Contain("onTimer", 120m).And.Contain("sleep", 180m);
        Sent(profile, off, ("onTimer", 60m)).Should().Equal("""{"timer":{"relativeHourToStart":1,"relativeMinuteToStart":0}}""");
        Sent(profile, off, ("sleep", 60m)).Should().BeNull();
        Sent(profile, ClimateState.Unknown, ("sleep", 60m)).Should().Equal("""{"sleepTimer":{"relativeHourToStop":1}}""");
    }

    [Fact]
    public void The_detailed_wind_is_preferred_when_the_unit_has_both()
    {
        var values = Writable("\"LOW\", \"SLOW\"");
        var profile = Profile($$"""{ "airFlow": { "windStrength": {{values}}, "windStrengthDetail": {{values}} } }""");

        Options(profile, "fan").Should().Equal("low", "slow");
        Sent(profile, ClimateState.Unknown, ("fan", "low")).Should().Equal("""{"airFlow":{"windStrengthDetail":"LOW"}}""");
    }

    [Theory]
    [InlineData("\"NATURE\"", "windStrengthDetail", "NATURE")]
    [InlineData("\"AUTO\", \"NATURE\"", "windStrengthDetail", "AUTO")]
    [InlineData("\"LOW\", \"MID\"", "windStrength", "AUTO")]
    public void The_automatic_wind_goes_by_the_property_that_has_it(string detailed, string property, string value)
    {
        var profile = Profile($$"""{ "airFlow": { "windStrength": {{Writable("\"AUTO\", \"HIGH\"")}}, "windStrengthDetail": {{Writable(detailed)}} } }""");

        Sent(profile, ClimateState.Unknown, ("fan", "auto")).Should().Equal($$$"""{"airFlow":{"{{{property}}}":"{{{value}}}"}}""");
        Options(profile, "fan").Should().NotContain("high", "a lista detalhada decide os outros ventos");
    }

    [Fact]
    public void The_wind_is_read_from_the_property_that_tells_it()
    {
        var byCommon = Profile($$"""{ "airFlow": { "windStrength": {{Writable("\"AUTO\"")}}, "windStrengthDetail": {{Writable("\"LOW\"")}} } }""");
        const string both = """{ "airFlow": { "windStrength": "AUTO", "windStrengthDetail": "LOW_MID" } }""";

        State("""{ "airFlow": { "windStrengthDetail": "NATURE" } }""")["fan"].Should().Be("auto");
        State(both)["fan"].Should().Be("lowMedium");
        State(both, byCommon)["fan"].Should().Be("auto");
    }

    [Fact]
    public void Every_function_of_the_catalog_is_read_and_sent_by_its_own_property()
    {
        var flag = Writable("true, false");
        const string number = """{ "mode": ["r"], "type": "number" }""";
        const string hours = """{ "mode": ["r", "w"], "type": "number" }""";
        string[] directions =
            ["rotateUpDown", "rotateLeftRight", "swirlWind", "forestWind", "airGuideWind", "highCeilingWind", "autoFitWind", "concentrationWind", "mannerWind", "longPowerWind"];
        var profile = Profile($$"""
            {
              "operation": { "airConOperationMode": {{Writable("\"POWER_ON\", \"POWER_OFF\"")}} },
              "airConJobMode": { "currentJobMode": {{Writable("\"COOL\"")}} },
              "temperatureInUnits": [{ "targetTemperature": { "mode": ["w"], "value": { "w": { "min": 18, "max": 30 } } }, "unit": "C" }],
              "airFlow": {
                "windStrengthDetail": {{Writable("\"HIGH\", \"MID_HIGH\", \"MID\", \"LOW_MID\", \"LOW\", \"SLOW_LOW\", \"SLOW\", \"BREEZE\", \"NATURE\"")}},
                "windStep": { "mode": ["r", "w"], "value": { "w": { "min": 1, "max": 7, "step": 1 } } }
              },
              "windDirection": { {{string.Join(", ", directions.Select(d => $"\"{d}\": {flag}"))}} },
              "powerSave": { "powerSaveEnabled": {{flag}} },
              "display": { "light": {{Writable("\"ON\", \"OFF\"")}} },
              "timer": { "relativeHourToStart": {{hours}}, "relativeHourToStop": {{hours}} },
              "sleepTimer": { "relativeHourToStop": {{hours}} },
              "filterInfo": { "filterRemainPercent": {{number}} },
              "airQualitySensor": { "humidity": {{number}}, "PM1": {{number}}, "PM2": {{number}}, "PM10": {{number}} },
              "runState": { "currentState": { "mode": ["r"], "type": "enum" } }
            }
            """);

        profile.Abilities.Select(a => a.Id).Should().Equal(ClimateCatalog.Controls.Select(c => c.Id), "o catálogo inteiro, na ordem dele");
        ClimateCatalog.OptionsOf(profile.Find<ChoiceAbility>("fan")!).Should().Equal(
            ("auto", "Auto"), ("breeze", "Leve"), ("slow", "1"), ("slowLow", "2"), ("low", "3"), ("lowMedium", "4"), ("medium", "5"), ("mediumHigh", "6"), ("high", "7"));
        profile.Abilities.OfType<SwitchAbility>().Where(s => s.Resource == "windDirection").SelectMany(s => Sent(profile, ClimateState.Unknown, (s.Id, true))!)
            .Should().Equal(directions.Select(d => $$$"""{"windDirection":{"{{{d}}}":true}}"""));
        Sent(profile, ClimateState.Unknown, ("fanStep", 5m), ("energySaving", true), ("displayLight", false)).Should().Equal(
            """{"airFlow":{"windStep":5}}""", """{"powerSave":{"powerSaveEnabled":true}}""", """{"display":{"light":"OFF"}}""");

        var state = State("""
            {
              "airFlow": { "windStep": 3 },
              "display": { "light": "ON" },
              "powerSave": { "powerSaveEnabled": false },
              "filterInfo": { "filterRemainPercent": 40 },
              "airQualitySensor": { "humidity": 55, "PM1": 4, "PM2": 9, "PM10": 12 },
              "runState": { "currentState": "ERROR" }
            }
            """);
        state.Values.Should().BeEquivalentTo(new Dictionary<string, object>
        {
            ["fanStep"] = 3m, ["displayLight"] = true, ["energySaving"] = false, ["filterLeft"] = 40m,
            ["humidity"] = 55m, ["pm1"] = 4m, ["pm25"] = 9m, ["pm10"] = 12m, ["fault"] = true,
        });
    }

    [Theory]
    [InlineData("""{ "windDirection": { "rotateUpDown": { "mode": ["r"], "value": { "r": [true, false] } } } }""", "só se lê")]
    [InlineData("""{ "windDirection": { "rotateUpDown": { "mode": ["w"], "value": { "w": [false] } } } }""", "não tem os dois valores")]
    [InlineData("""{ "windDirection": { "sidewaysWind": { "mode": ["w"], "value": { "w": [true, false] } } } }""", "nome desconhecido")]
    [InlineData("""{ "airFlow": { "windStrength": { "mode": ["w"], "value": { "w": ["UNHEARD_OF"] } } } }""", "valor desconhecido")]
    public void What_cannot_be_changed_or_named_is_not_offered(string property, string why) => Profile(property).Abilities.Should().BeEmpty(why);

    [Fact]
    public void The_reason_names_only_the_modes_that_the_unit_has()
    {
        const string range = """{ "mode": ["w"], "value": { "w": { "min": 16, "max": 30 } } }""";
        string? Reason(string modes) => ClimateRules.Blocked(
            Profile($$"""
                {
                  "airConJobMode": { "currentJobMode": {{Writable(modes)}} },
                  "temperatureInUnits": [{ "coolTargetTemperature": {{range}}, "heatTargetTemperature": {{range}}, "autoTargetTemperature": {{range}}, "unit": "C" }]
                }
                """).Find<RangeAbility>("target")!,
            true,
            "dry");

        Reason("\"COOL\", \"AIR_DRY\"").Should().Be("Só no Frio");
        Reason("\"COOL\", \"AIR_DRY\", \"HEAT\", \"AUTO\"").Should().Be("Só no Frio, no Quente e no Auto");
    }

    [Theory]
    [InlineData("1103", nameof(ClimateStatus.TokenRefused))]
    [InlineData("1218", nameof(ClimateStatus.TokenRefused))]
    [InlineData("1307", nameof(ClimateStatus.TokenRefused))]
    [InlineData("1222", nameof(ClimateStatus.Offline))]
    [InlineData("1306", nameof(ClimateStatus.Busy))]
    [InlineData("1309", nameof(ClimateStatus.Busy))]
    [InlineData("1309", nameof(ClimateStatus.TokenRefused), true)]
    [InlineData("1306", nameof(ClimateStatus.Busy), true)]
    [InlineData("1310", nameof(ClimateStatus.TokenRefused), true)]
    [InlineData("1304", nameof(ClimateStatus.TermsPending), true)]
    [InlineData("1304", nameof(ClimateStatus.Failed))]
    [InlineData("2207", nameof(ClimateStatus.NotSupported))]
    [InlineData("2301", nameof(ClimateStatus.NotSupported))]
    [InlineData("2305", nameof(ClimateStatus.NotSupported))]
    [InlineData("2209", nameof(ClimateStatus.Failed))]
    [InlineData("2000", nameof(ClimateStatus.Failed))]
    [InlineData(null, nameof(ClimateStatus.Failed))]
    public void Each_code_of_the_maker_has_one_meaning(string? code, string status, bool listing = false) =>
        ThinqMapping.StatusOf(code, listing).ToString().Should().Be(status);

    [Theory]
    [InlineData("BR", "aic")]
    [InlineData("US", "aic")]
    [InlineData("KR", "kic")]
    [InlineData("PT", "eic")]
    [InlineData("ZZ", null)]
    [InlineData("br", null)]
    public void Each_country_has_its_region(string country, string? region) => ThinqRegions.Of(country).Should().Be(region);
}
