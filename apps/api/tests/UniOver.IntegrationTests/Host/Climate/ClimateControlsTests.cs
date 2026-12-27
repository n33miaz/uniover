using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>A lista de controles de cada aparelho e o <c>set</c> que os muda, de ponta a ponta.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateControlsTests(PostgresFixture postgres)
{
    private const string Switch = """{ "mode": ["r", "w"], "type": "boolean", "value": { "r": [true, false], "w": [true, false] } }""";
    private const string Power = """{ "airConOperationMode": { "mode": ["r", "w"], "type": "enum", "value": { "w": ["POWER_ON", "POWER_OFF"] } } }""";
    private const string Timer = """{ "relativeHourToStop": { "mode": ["r", "w"], "type": "number" }, "relativeMinuteToStop": { "mode": ["r", "w"], "type": "number" } }""";
    private const string Read = """{ "mode": ["r"], "type": "number" }""";

    private static string Values(string values) => $$"""{ "mode": ["r", "w"], "type": "enum", "value": { "r": [{{values}}], "w": [{{values}}] } }""";

    private static string Range(string min, string max, string step) =>
        $$"""{ "mode": ["w"], "type": "range", "value": { "w": { "min": {{min}}, "max": {{max}}, "step": {{step}} } } }""";

    /// <summary>Só esfria: a temperatura é gravada por uma propriedade do modo e lida por outra.</summary>
    private static readonly (string Name, string Properties, string State) CoolOnly = (
        "Sala",
        $$"""
        {
          "operation": {{Power}},
          "airConJobMode": { "currentJobMode": {{Values("\"FAN\", \"COOL\", \"AIR_CLEAN\", \"AIR_DRY\"")}} },
          "airFlow": {
            "windStrength": {{Values("\"AUTO\", \"LOW\", \"MID\", \"HIGH\"")}},
            "windStrengthDetail": {{Values("\"NATURE\", \"LOW\", \"MID\", \"HIGH\", \"BREEZE\", \"UNHEARD_OF\"")}}
          },
          "temperatureInUnits": [
            { "currentTemperature": {{Read}}, "targetTemperature": {{Read}}, "coolTargetTemperature": {{Range("18", "30", "1")}}, "unit": "C" }
          ]
        }
        """,
        """
        {
          "operation": { "airConOperationMode": "POWER_ON" },
          "airConJobMode": { "currentJobMode": "COOL" },
          "airFlow": { "windStrength": "AUTO", "windStrengthDetail": "NATURE" },
          "temperatureInUnits": [{ "currentTemperature": 25, "targetTemperature": 19, "unit": "C" }]
        }
        """);

    /// <summary>Também esquenta, e está num modo sem temperatura.</summary>
    private static readonly (string Name, string Properties, string State) Heating = (
        "Quarto",
        $$"""
        {
          "operation": {{Power}},
          "airConJobMode": { "currentJobMode": {{Values("\"COOL\", \"HEAT\", \"AIR_DRY\"")}} },
          "airFlow": { "windStrength": {{Values("\"LOW\", \"HIGH\"")}} },
          "windDirection": { "rotateUpDown": {{Switch}} },
          "temperatureInUnits": [
            {
              "currentTemperature": {{Read}}, "unit": "C",
              "coolTargetTemperature": {{Range("16", "30", "0.5")}}, "heatTargetTemperature": {{Range("16", "30", "0.5")}}
            }
          ],
          "timer": {{Timer}}
        }
        """,
        """
        {
          "operation": { "airConOperationMode": "POWER_ON" },
          "airConJobMode": { "currentJobMode": "AIR_DRY" },
          "airFlow": { "windStrength": "LOW" },
          "windDirection": { "rotateUpDown": false },
          "temperatureInUnits": [{ "currentTemperature": 21.5, "unit": "C" }],
          "timer": { "relativeHourToStop": 1, "relativeMinuteToStop": 30 }
        }
        """);

    /// <summary>Um cassete de quatro vias, desligado.</summary>
    private static readonly (string Name, string Properties, string State) FourWays = (
        "Loja",
        $$"""
        {
          "operation": {{Power}},
          "airConJobMode": { "currentJobMode": {{Values("\"COOL\", \"AIR_DRY\"")}} },
          "airFlow": { "windStrength": {{Values("\"LOW\", \"HIGH\"")}} },
          "windDirection": { "swirlWind": {{Switch}} },
          "temperatureInUnits": [{ "currentTemperature": {{Read}}, "targetTemperature": {{Range("18", "30", "1")}}, "unit": "C" }],
          "timer": {{Timer}},
          "filterInfo": { "filterRemainPercent": {{Read}} },
          "runState": { "currentState": { "mode": ["r"], "type": "enum", "value": { "r": ["NORMAL", "ERROR"] } } }
        }
        """,
        """
        {
          "operation": { "airConOperationMode": "POWER_OFF" },
          "airConJobMode": { "currentJobMode": "COOL" },
          "airFlow": { "windStrength": "HIGH" },
          "windDirection": { "swirlWind": false },
          "temperatureInUnits": [{ "currentTemperature": 27, "targetTemperature": 23, "unit": "C" }],
          "filterInfo": { "filterRemainPercent": 67 },
          "runState": { "currentState": "NORMAL" }
        }
        """);

    [Fact]
    public Task A_unit_that_only_cools_is_described_whole() => ShouldAnswerAsync(CoolOnly, """
        {"id": "ID", "name": "Sala", "online": true,
         "state": {"power": true, "mode": "cool", "target": 19, "current": 25, "fan": "auto", "offInMinutes": null, "readAt": "READ"},
         "can": {"modes": ["fan", "cool", "dry"], "fan": ["auto", "low", "medium", "high"], "min": 18, "max": 30, "step": 1, "offTimer": false}, "controls": [
          {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": true},
          {"id": "mode", "kind": "choice", "place": "main", "label": "Modo", "value": "cool", "options": [{"id": "cool", "label": "Frio"}, {"id": "dry", "label": "Seco"}, {"id": "fan", "label": "Vento"}]},
          {"id": "target", "kind": "range", "place": "main", "label": "Temperatura", "value": 19, "min": 18, "max": 30, "step": 1, "unit": "C"},
          {"id": "fan", "kind": "choice", "place": "air", "label": "Vento", "value": "auto", "options": [{"id": "auto", "label": "Auto"}, {"id": "breeze", "label": "Leve"}, {"id": "low", "label": "1"}, {"id": "medium", "label": "2"}, {"id": "high", "label": "3"}]}]}
        """);

    [Fact]
    public Task A_unit_that_heats_is_described_whole_in_a_mode_without_degrees() => ShouldAnswerAsync(Heating, """
        {"id": "ID", "name": "Quarto", "online": true,
         "state": {"power": true, "mode": "dry", "target": null, "current": 21.5, "fan": "low", "offInMinutes": 90, "readAt": "READ"},
         "can": {"modes": ["cool", "heat", "dry"], "fan": ["low", "high"], "min": null, "max": null, "step": null, "offTimer": true}, "controls": [
          {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": true},
          {"id": "mode", "kind": "choice", "place": "main", "label": "Modo", "value": "dry", "options": [{"id": "cool", "label": "Frio"}, {"id": "heat", "label": "Quente"}, {"id": "dry", "label": "Seco"}]},
          {"id": "target", "kind": "range", "place": "main", "label": "Temperatura", "value": null, "min": 16, "max": 30, "step": 0.5, "unit": "C", "blocked": "Só no Frio e no Quente"},
          {"id": "fan", "kind": "choice", "place": "air", "label": "Vento", "value": "low", "options": [{"id": "low", "label": "1"}, {"id": "high", "label": "2"}]},
          {"id": "swingVertical", "kind": "switch", "place": "air", "label": "Sobe e Desce", "value": false},
          {"id": "offTimer", "kind": "timer", "place": "time", "label": "Desligar em", "value": 90, "max": 1440}]}
        """);

    [Fact]
    public Task A_unit_of_four_ways_is_described_whole_while_it_is_off() => ShouldAnswerAsync(FourWays, """
        {"id": "ID", "name": "Loja", "online": true,
         "state": {"power": false, "mode": "cool", "target": 23, "current": 27, "fan": "high", "offInMinutes": null, "readAt": "READ"},
         "can": {"modes": ["cool", "dry"], "fan": ["low", "high"], "min": 18, "max": 30, "step": 1, "offTimer": true}, "controls": [
          {"id": "power", "kind": "switch", "place": "main", "label": "Ligado", "value": false},
          {"id": "mode", "kind": "choice", "place": "main", "label": "Modo", "value": "cool", "options": [{"id": "cool", "label": "Frio"}, {"id": "dry", "label": "Seco"}], "blocked": "Ligue o ar"},
          {"id": "target", "kind": "range", "place": "main", "label": "Temperatura", "value": 23, "min": 18, "max": 30, "step": 1, "unit": "C", "blocked": "Ligue o ar"},
          {"id": "fan", "kind": "choice", "place": "air", "label": "Vento", "value": "high", "options": [{"id": "low", "label": "1"}, {"id": "high", "label": "2"}], "blocked": "Ligue o ar"},
          {"id": "swirl", "kind": "switch", "place": "air", "label": "Vento em Volta", "value": false, "blocked": "Ligue o ar"},
          {"id": "offTimer", "kind": "timer", "place": "time", "label": "Desligar em", "value": null, "max": 1440, "blocked": "Ligue o ar"},
          {"id": "filterLeft", "kind": "info", "place": "info", "label": "Filtro", "value": 67, "unit": "%"},
          {"id": "fault", "kind": "info", "place": "info", "label": "Defeito", "value": false}]}
        """);

    [Fact]
    public async Task Set_changes_any_control_and_answers_with_the_unit_read_again()
    {
        var maker = Maker(Heating);
        await using var app = await StartAsync(postgres, maker);
        var (owner, id) = await ConnectedUnitAsync(app, Heating.Name);

        var unit = await OkAsync(ControlAsync(app, owner, id, JsonNode.Parse(
            """{ "fan": "high", "set": { "offTimer": 120, "swingVertical": true, "target": 22.5, "mode": "cool" } }""")!));

        ShouldSend(
            maker,
            """{"airConJobMode":{"currentJobMode":"COOL"}}""",
            """{"temperatureInUnits":{"coolTargetTemperature":22.5,"unit":"C"}}""",
            """{"airFlow":{"windStrength":"HIGH"}}""",
            """{"windDirection":{"rotateUpDown":true}}""",
            """{"timer":{"relativeHourToStop":2,"relativeMinuteToStop":0}}""");
        Control(unit, "swingVertical").GetProperty("value").GetBoolean().Should().BeTrue();
        Control(unit, "offTimer").GetProperty("value").GetInt32().Should().Be(120);
        unit.GetProperty("state").GetProperty("offInMinutes").GetInt32().Should().Be(120, "as duas formas dizem o mesmo");

        var cleared = await OkAsync(ControlAsync(app, owner, id, JsonNode.Parse("""{ "set": { "offTimer": null } }""")!));
        Control(cleared, "offTimer").GetProperty("value").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Theory]
    [InlineData("""{ "set": { "swingHorizontal": true } }""", "o aparelho não tem")]
    [InlineData("""{ "set": { "rotateUpDown": true } }""", "nome do fabricante")]
    [InlineData("""{ "set": { "swingVertical": "true" } }""", "valor de outro tipo")]
    [InlineData("""{ "set": { "swingVertical": null } }""", "só o temporizador se apaga")]
    [InlineData("""{ "set": { "mode": "auto" } }""", "opção que não existe")]
    [InlineData("""{ "set": { "mode": "cool", "target": 31 } }""", "acima do limite")]
    [InlineData("""{ "set": { "mode": "cool", "target": 22.3 } }""", "fora do passo")]
    [InlineData("""{ "set": { "target": 22 } }""", "o modo atual não tem temperatura")]
    [InlineData("""{ "set": { "offTimer": 0 } }""", "abaixo do limite")]
    [InlineData("""{ "set": { "offTimer": 1441 } }""", "acima do limite")]
    [InlineData("""{ "set": { "offTimer": 1.5 } }""", "minuto quebrado")]
    [InlineData("""{ "set": { "offTimer": [60] } }""", "nem número nem nulo")]
    [InlineData("""{ "fan": "high", "set": { "swingVertical": true, "light": true } }""", "um só já recusa tudo")]
    public async Task What_the_unit_does_not_accept_refuses_the_whole_request(string change, string why)
    {
        var maker = Maker(Heating);
        await using var app = await StartAsync(postgres, maker);
        var (owner, id) = await ConnectedUnitAsync(app, Heating.Name);
        maker.Calls.Clear();

        await ProblemAsync(ControlAsync(app, owner, id, JsonNode.Parse(change)!), HttpStatusCode.UnprocessableEntity, "climate-not-supported");

        maker.Calls.Should().BeEmpty(why);
    }

    [Theory]
    [InlineData("""{ "set": { "swirl": true } }""")]
    [InlineData("""{ "set": { "power": false, "swirl": true } }""")]
    [InlineData("""{ "set": { "offTimer": 60 } }""")]
    [InlineData("""{ "mode": "dry" }""")]
    [InlineData("""{ "set": { "fault": true } }""")]
    public async Task A_blocked_control_is_refused_until_the_same_request_turns_the_unit_on(string change)
    {
        var maker = Maker(FourWays);
        var clock = new ClimateClock();
        await using var app = await StartAsync(postgres, maker, clock: clock);
        var (owner, id) = await ConnectedUnitAsync(app, FourWays.Name);
        maker.Calls.Clear();

        await ProblemAsync(ControlAsync(app, owner, id, JsonNode.Parse(change)!), HttpStatusCode.UnprocessableEntity, "climate-not-supported");
        maker.Calls.Should().BeEmpty();

        var pending = OkAsync(ControlAsync(app, owner, id, JsonNode.Parse("""{ "set": { "swirl": true, "power": true } }""")!));
        await clock.WaitStarted.Task.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);
        clock.Advance(ClimateClock.Wait);
        var unit = await pending;
        ShouldSend(maker, """{"operation":{"airConOperationMode":"POWER_ON"}}""", """{"windDirection":{"swirlWind":true}}""");
        Control(unit, "swirl").TryGetProperty("blocked", out _).Should().BeFalse();
    }

    [Theory]
    [InlineData("""{ "power": true, "set": { "power": true } }""")]
    [InlineData("""{ "fan": "low", "set": { "fan": "high" } }""")]
    [InlineData("""{ "set": {} }""")]
    public async Task One_function_in_both_forms_or_an_empty_set_is_a_validation_error(string change)
    {
        var maker = Maker(Heating);
        await using var app = await StartAsync(postgres, maker);
        var (owner, id) = await ConnectedUnitAsync(app, Heating.Name);
        maker.Calls.Clear();

        await ProblemAsync(ControlAsync(app, owner, id, JsonNode.Parse(change)!), HttpStatusCode.BadRequest, "validation-failed");

        maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task Describing_the_controls_makes_no_new_call()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Calls.Clear();

        var body = await UnitsAsync(app, owner);
        body.GetProperty("units").EnumerateArray().Should().OnlyContain(u => u.GetProperty("controls").GetArrayLength() > 0);
        maker.Calls.Should().HaveCount(5, "a lista, e o perfil e o estado de cada um dos dois aparelhos");

        maker.Calls.Clear();
        app.Time!.Advance(TimeSpan.FromSeconds(6));
        await UnitsAsync(app, owner);
        maker.Calls.Should().HaveCount(3, "a lista e o estado de cada um: o perfil já se sabe");
    }

    private static FakeMaker Maker((string Name, string Properties, string State) unit) => FakeMaker.With(unit.Name, unit.Properties, unit.State);

    private static JsonElement Control(JsonElement unit, string id) =>
        unit.GetProperty("controls").EnumerateArray().Single(c => c.GetProperty("id").GetString() == id);

    private static async Task<(string Owner, string Id)> ConnectedUnitAsync(Training.TrainingApp app, string name)
    {
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        return (owner, await IdOfAsync(app, owner, name));
    }

    private async Task ShouldAnswerAsync((string Name, string Properties, string State) unit, string expected)
    {
        await using var app = await StartAsync(postgres, Maker(unit));
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);

        var actual = Unit(await UnitsAsync(app, owner), unit.Name);

        var wanted = JsonNode.Parse(expected)!;
        wanted["id"] = actual.GetProperty("id").GetString();
        wanted["state"]!["readAt"] = actual.GetProperty("state").GetProperty("readAt").GetString();
        JsonNode.DeepEquals(JsonNode.Parse(actual.GetRawText()), wanted).Should().BeTrue(actual.GetRawText());
    }
}
