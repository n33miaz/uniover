using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Npgsql;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>O contrato HTTP do Clima de ponta a ponta, contra a nuvem do fabricante em memória.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateEndpointsTests(PostgresFixture postgres)
{
    private const string Module = "module:climate";

    /// <summary>The SHA-256 of the key that the public SDK of the maker ships to everybody.</summary>
    private const string PublicKeyHash = "29edcd9040ded76f9abf39773dc106f8fd1674884089f9ac35cd13a7dea5e22e";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly (HttpMethod Method, string Path)[] Routes =
    [
        (HttpMethod.Get, "/units"),
        (HttpMethod.Post, "/units/off"),
        (HttpMethod.Post, $"/units/{Guid.Empty}/state"),
        (HttpMethod.Put, $"/units/{Guid.Empty}/off-timer"),
        (HttpMethod.Delete, $"/units/{Guid.Empty}/off-timer"),
        (HttpMethod.Put, "/connection"),
        (HttpMethod.Delete, "/connection"),
    ];

    [Fact]
    public async Task With_the_module_off_every_route_answers_404()
    {
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { Extra = TurnedOff });
        var owner = await OwnerAsync(app);

        foreach (var (method, path) in Routes)
        {
            foreach (var bearer in new[] { owner, null })
            {
                using var response = await app.SendAsync(method, Base + path, method == HttpMethod.Get ? null : new { }, bearer);
                response.StatusCode.Should().Be(HttpStatusCode.NotFound, $"{method} {path}");
            }
        }
    }

    [Fact]
    public async Task Every_route_asks_for_a_session_and_for_the_permission()
    {
        await using var app = await StartAsync(postgres, new FakeMaker());
        var guest = await GuestAsync(app, "Alice", 11, "module:shopping");

        foreach (var (method, path) in Routes)
        {
            using var anonymous = await app.SendAsync(method, Base + path, method == HttpMethod.Get ? null : new { });
            anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"{method} {path}");
            using var refused = await app.SendAsync(method, Base + path, method == HttpMethod.Get ? null : new { }, guest);
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden, $"{method} {path}");
        }
    }

    [Fact]
    public async Task Without_a_connection_there_are_no_units_and_no_call()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);

        var body = await UnitsAsync(app, await OwnerAsync(app));

        body.GetProperty("connection").GetString().Should().Be("none");
        body.GetProperty("units").GetArrayLength().Should().Be(0);
        maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task Connected_the_units_come_as_each_one_reports_itself()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var alice = await GuestAsync(app, "Alice", 12, Module);
        await ConnectedAsync(app, alice);

        var body = await UnitsAsync(app, alice);

        body.GetProperty("connection").GetString().Should().Be("ok");
        body.GetProperty("units").GetArrayLength().Should().Be(2, "a lavadora não é ar-condicionado");
        var living = Unit(body, "Sala");
        Guid.TryParse(living.GetProperty("id").GetString(), out _).Should().BeTrue();
        living.GetProperty("online").GetBoolean().Should().BeTrue();
        JsonElement.DeepEquals(living.GetProperty("can"), JsonDocument.Parse(
            """{"modes":["cool","heat","dry"],"fan":["low","medium","high","auto"],"min":18,"max":30,"step":1,"offTimer":true}""").RootElement)
            .Should().BeTrue(living.GetRawText());
        var state = living.GetProperty("state");
        state.GetProperty("power").GetBoolean().Should().BeTrue();
        state.GetProperty("mode").GetString().Should().Be("cool");
        state.GetProperty("target").GetDecimal().Should().Be(23);
        state.GetProperty("current").GetDecimal().Should().Be(25.5m);
        state.GetProperty("fan").GetString().Should().Be("medium");
        state.GetProperty("offInMinutes").ValueKind.Should().Be(JsonValueKind.Null);
        state.GetProperty("readAt").GetDateTimeOffset().Should().Be(app.Time!.GetUtcNow());
        Unit(body, "Quarto").GetProperty("can").GetProperty("offTimer").GetBoolean().Should().BeFalse();

        body.GetRawText().Should().NotContain(FakeMaker.LivingId, "o id do fabricante não sai daqui");
        var call = maker.Calls.Last();
        call.Address.Scheme.Should().Be("https");
        call.Address.Host.Should().Be("api-aic.lgthinq.com");
        call.Headers["authorization"].Should().Be("Bearer " + Token);
        call.Headers["x-country"].Should().Be("BR");
        call.Headers["x-api-key"].Should().Be(ApiKey);
        call.Headers["x-service-phase"].Should().Be("OP");
        call.Headers["x-client-id"].Should().NotBeNullOrEmpty();
        call.Headers["x-message-id"].Should().HaveLength(22);
    }

    [Fact]
    public async Task The_ids_stay_the_same_between_reads_and_the_abilities_are_asked_once()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);

        var first = await IdOfAsync(app, owner, "Sala");
        app.Time!.Advance(TimeSpan.FromSeconds(30));
        (await IdOfAsync(app, owner, "Sala")).Should().Be(first);

        maker.Calls.Count(c => c.Path.EndsWith("/profile", StringComparison.Ordinal)).Should().Be(2, "uma vez por aparelho");
    }

    [Fact]
    public async Task The_token_is_stored_encrypted_and_never_shows_in_answers_or_logs()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        var seen = new StringBuilder();
        using (var connected = await ConnectAsync(app, owner))
        {
            seen.Append(await TextAsync(connected)).Append(connected.Headers);
        }

        seen.Append((await UnitsAsync(app, owner)).GetRawText());
        maker.Instead = _ => throw new HttpRequestException("falha com " + Token);
        app.Time!.Advance(TimeSpan.FromSeconds(30));
        seen.Append((await UnitsAsync(app, owner)).GetRawText());
        maker.Instead = _ => FakeMaker.Error("1103", HttpStatusCode.Unauthorized);
        using (var refused = await ConnectAsync(app, owner))
        {
            seen.Append(await TextAsync(refused));
        }

        seen.ToString().Should().NotContain(Token);
        string.Join('\n', app.Logs.Lines.Concat(app.Logs.Scopes)).Should().NotContain(Token).And.NotContain(ApiKey).And.NotContain(FakeMaker.LivingId);
        var stored = await ScalarAsync<byte[]>(app, "SELECT token FROM climate.connections");
        Encoding.UTF8.GetString(stored).Should().NotContain(Token);
        stored.Length.Should().Be(1 + 12 + 16 + Token.Length);
    }

    [Fact]
    public async Task A_blank_api_key_sends_the_public_constant()
    {
        var sent = await SentApiKeyAsync(string.Empty);

        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sent))).Should().Be(PublicKeyHash);
    }

    [Fact]
    public async Task A_configured_api_key_wins() => (await SentApiKeyAsync(ApiKey)).Should().Be(ApiKey);

    private async Task<string> SentApiKeyAsync(string configured)
    {
        var maker = new FakeMaker();
        var settings = Settings();
        settings["Modules:Climate:ApiKey"] = configured;
        await using var app = await StartAsync(postgres, maker, settings);
        await ConnectedAsync(app, await OwnerAsync(app));
        return maker.Calls.Should().ContainSingle().Which.Headers["x-api-key"];
    }

    [Theory]
    [InlineData("1103")]
    [InlineData("1218")]
    [InlineData("1307")]
    public async Task A_token_the_maker_refuses_is_not_stored(string code)
    {
        var maker = new FakeMaker { Instead = _ => FakeMaker.Error(code, HttpStatusCode.Unauthorized) };
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);

        await ProblemAsync(ConnectAsync(app, owner), HttpStatusCode.UnprocessableEntity, "climate-token-refused");

        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("none");
    }

    [Theory]
    [InlineData("", "BR")]
    [InlineData("com espaço", "BR")]
    [InlineData(Token, "Brasil")]
    [InlineData(Token, "")]
    public async Task A_malformed_connection_is_a_validation_error(string token, string country)
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);

        await ProblemAsync(ConnectAsync(app, await OwnerAsync(app), token, country), HttpStatusCode.BadRequest, "validation-failed");

        maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task A_country_the_maker_does_not_serve_is_refused_without_a_call()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);

        await ProblemAsync(ConnectAsync(app, await OwnerAsync(app), country: "ZZ"), HttpStatusCode.UnprocessableEntity, "climate-token-refused");

        maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task A_token_refused_later_changes_the_connection()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = _ => FakeMaker.Error("1218", HttpStatusCode.Unauthorized);

        var body = await UnitsAsync(app, owner);

        body.GetProperty("connection").GetString().Should().Be("refused");
        body.GetProperty("units").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public async Task A_token_without_permission_to_list_the_units_is_refused()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = _ => FakeMaker.Error("1309", HttpStatusCode.Forbidden);

        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("refused");
        await ProblemAsync(ConnectAsync(app, owner), HttpStatusCode.UnprocessableEntity, "climate-token-refused");
    }

    [Fact]
    public async Task Disconnecting_erases_the_token_and_the_ids()
    {
        await using var app = await StartAsync(postgres, new FakeMaker());
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        var id = await IdOfAsync(app, owner, "Sala");

        using var gone = await app.SendAsync(HttpMethod.Delete, Base + "/connection", bearer: owner);

        gone.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await ScalarAsync<long>(app, "SELECT (SELECT count(*) FROM climate.connections) + (SELECT count(*) FROM climate.units)")).Should().Be(0);
        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("none");
        using var after = await ControlAsync(app, owner, id, new { power = true });
        after.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task A_command_sends_only_what_changed_and_answers_with_the_unit_read_again()
    {
        var maker = new FakeMaker();
        var clock = new ClimateClock();
        await using var app = await StartAsync(postgres, maker, clock: clock);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        var id = await IdOfAsync(app, owner, "Sala");

        var pending = OkAsync(ControlAsync(app, owner, id, new { power = true, mode = "heat", target = 22, fan = "high" }));
        await clock.WaitStarted.Task.WaitAsync(TimeSpan.FromSeconds(20), Ct);
        ShouldSend(maker, """{"operation":{"airConOperationMode":"POWER_ON"}}""");
        clock.Advance(ClimateClock.Wait);
        var unit = await pending;

        unit.GetProperty("id").GetString().Should().Be(id);
        unit.GetProperty("state").GetProperty("mode").GetString().Should().Be("heat");
        unit.GetProperty("state").GetProperty("target").GetDecimal().Should().Be(22);
        unit.GetProperty("state").GetProperty("fan").GetString().Should().Be("high");
        ShouldSend(
            maker,
            """{"operation":{"airConOperationMode":"POWER_ON"}}""",
            """{"airConJobMode":{"currentJobMode":"HEAT"}}""",
            """{"temperatureInUnits":{"targetTemperature":22,"unit":"C"}}""",
            """{"airFlow":{"windStrength":"HIGH"}}""");
        maker.Controls.Should().OnlyContain(c => c.Headers["x-conditional-control"] == "true" && c.Path == $"/devices/{FakeMaker.LivingId}/control");
        maker.Calls.Last().Path.Should().EndWith("/state");
    }

    [Theory]
    [InlineData("""{ "mode": "auto" }""")]
    [InlineData("""{ "mode": "turbo" }""")]
    [InlineData("""{ "fan": "turbo" }""")]
    [InlineData("""{ "target": 17 }""")]
    [InlineData("""{ "target": 31 }""")]
    [InlineData("""{ "target": 22.5 }""")]
    [InlineData("""{ "power": true, "target": 40 }""")]
    public async Task What_the_unit_does_not_have_is_refused_before_any_command(string change)
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        var id = await IdOfAsync(app, owner, "Sala");

        await ProblemAsync(
            ControlAsync(app, owner, id, JsonNode.Parse(change)!), HttpStatusCode.UnprocessableEntity, "climate-not-supported");

        maker.Controls.Should().BeEmpty();
    }

    [Fact]
    public async Task An_empty_change_is_a_validation_error()
    {
        await using var app = await StartAsync(postgres, new FakeMaker());
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);

        await ProblemAsync(ControlAsync(app, owner, await IdOfAsync(app, owner, "Sala"), new { }), HttpStatusCode.BadRequest, "validation-failed");
    }

    [Theory]
    [InlineData("1222", HttpStatusCode.Conflict, "climate-unit-offline")]
    [InlineData("2207", HttpStatusCode.UnprocessableEntity, "climate-not-supported")]
    [InlineData("2305", HttpStatusCode.UnprocessableEntity, "climate-not-supported")]
    [InlineData("2208", HttpStatusCode.BadGateway, "climate-maker-failed")]
    [InlineData("2000", HttpStatusCode.BadGateway, "climate-maker-failed")]
    [InlineData("1103", HttpStatusCode.BadGateway, "climate-maker-failed")]
    public async Task The_refusal_of_the_maker_becomes_the_code_of_the_contract(string code, HttpStatusCode status, string problem)
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        var id = await IdOfAsync(app, owner, "Sala");
        maker.Instead = call => call.Path.EndsWith("/control", StringComparison.Ordinal) ? FakeMaker.Error(code) : null;

        await ProblemAsync(ControlAsync(app, owner, id, new { power = false }), status, problem);
    }

    [Fact]
    public async Task A_unit_without_connection_stays_in_the_list_and_refuses_commands()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = call => call.Path == $"/devices/{FakeMaker.LivingId}/state" ? FakeMaker.Error("1222") : null;

        var body = await UnitsAsync(app, owner);

        body.GetProperty("connection").GetString().Should().Be("ok");
        Unit(body, "Sala").GetProperty("online").GetBoolean().Should().BeFalse();
        Unit(body, "Quarto").GetProperty("online").GetBoolean().Should().BeTrue();
        var id = Unit(body, "Sala").GetProperty("id").GetString()!;
        await ProblemAsync(ControlAsync(app, owner, id, new { power = true }), HttpStatusCode.Conflict, "climate-unit-offline");
        maker.Controls.Should().BeEmpty();
    }

    [Fact]
    public async Task After_too_many_calls_the_module_waits_with_the_last_known_state()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        var id = await IdOfAsync(app, owner, "Sala");
        var readAt = app.Time!.GetUtcNow();
        maker.Instead = _ => FakeMaker.Error("1306", HttpStatusCode.TooManyRequests);
        app.Time.Advance(TimeSpan.FromSeconds(10));

        var busy = await UnitsAsync(app, owner);
        busy.GetProperty("connection").GetString().Should().Be("busy");
        Unit(busy, "Sala").GetProperty("state").GetProperty("readAt").GetDateTimeOffset().Should().Be(readAt);

        var calls = maker.Calls.Count;
        app.Time.Advance(TimeSpan.FromSeconds(20));
        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("busy");
        using (var refused = await ControlAsync(app, owner, id, new { power = false }))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
            refused.Headers.RetryAfter!.Delta.Should().Be(TimeSpan.FromSeconds(40));
            (await TextAsync(refused)).Should().Contain("climate-busy");
        }

        maker.Calls.Should().HaveCount(calls, "durante a espera nada é chamado");
        maker.Instead = null;
        app.Time.Advance(TimeSpan.FromSeconds(41));
        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("ok");
    }

    [Fact]
    public async Task Reads_within_a_few_seconds_and_at_the_same_time_make_one_call()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Calls.Clear();
        maker.HoldList = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        var reads = Enumerable.Range(0, 8).Select(_ => UnitsAsync(app, owner)).ToArray();
        await maker.ListAsked.Task.WaitAsync(Ct);
        maker.HoldList.SetResult();
        await Task.WhenAll(reads);
        await UnitsAsync(app, owner);

        maker.Calls.Count(c => c.Path == "/devices").Should().Be(1);
        app.Time!.Advance(TimeSpan.FromSeconds(6));
        await UnitsAsync(app, owner);
        maker.Calls.Count(c => c.Path == "/devices").Should().Be(2);
    }

    [Fact]
    public async Task The_off_timer_is_set_and_cleared()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        var url = $"{Base}/units/{await IdOfAsync(app, owner, "Sala")}/off-timer";

        var set = await OkAsync(app.SendAsync(HttpMethod.Put, url, new { minutes = 90 }, owner));
        set.GetProperty("state").GetProperty("offInMinutes").GetInt32().Should().Be(90);
        var cleared = await OkAsync(app.SendAsync(HttpMethod.Delete, url, bearer: owner));
        cleared.GetProperty("state").GetProperty("offInMinutes").ValueKind.Should().Be(JsonValueKind.Null);

        ShouldSend(
            maker,
            """{"timer":{"relativeHourToStop":1,"relativeMinuteToStop":30}}""",
            """{"timer":{"relativeHourToStop":0,"relativeMinuteToStop":0}}""");
        foreach (var minutes in new[] { 0, 1441 })
        {
            await ProblemAsync(app.SendAsync(HttpMethod.Put, url, new { minutes }, owner), HttpStatusCode.BadRequest, "validation-failed");
        }

        var bedroom = $"{Base}/units/{await IdOfAsync(app, owner, "Quarto")}/off-timer";
        await ProblemAsync(app.SendAsync(HttpMethod.Put, bedroom, new { minutes = 60 }, owner), HttpStatusCode.UnprocessableEntity, "climate-not-supported");
    }

    [Fact]
    public async Task The_unit_of_another_account_answers_like_one_that_does_not_exist()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var alice = await GuestAsync(app, "Alice", 13, Module);
        var bruno = await GuestAsync(app, "Bruno", 14, Module);
        await ConnectedAsync(app, alice);
        await ConnectedAsync(app, bruno);
        var ofAlice = await IdOfAsync(app, alice, "Sala");
        (await IdOfAsync(app, bruno, "Sala")).Should().NotBe(ofAlice, "o id é de cada conta");

        // Nem o dono do sistema alcança o aparelho de outra pessoa.
        foreach (var other in new[] { bruno, await OwnerAsync(app) })
        {
            foreach (var (method, path, body) in new (HttpMethod, string, object?)[]
            {
                (HttpMethod.Post, "state", new { power = false }),
                (HttpMethod.Put, "off-timer", new { minutes = 30 }),
                (HttpMethod.Delete, "off-timer", null),
            })
            {
                using var foreign = await app.SendAsync(method, $"{Base}/units/{ofAlice}/{path}", body, other);
                using var unknown = await app.SendAsync(method, $"{Base}/units/{Guid.NewGuid()}/{path}", body, other);
                foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);
                unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
                WithoutTrace(await TextAsync(foreign)).Should().Be(WithoutTrace(await TextAsync(unknown)));
            }
        }

        maker.Controls.Should().BeEmpty();
    }

    [Fact]
    public async Task The_simulated_provider_has_units_with_different_abilities()
    {
        var maker = new FakeMaker();
        var settings = Settings();
        settings["Modules:Climate:Provider"] = "Simulated";
        settings["Modules:Climate:ApiKey"] = string.Empty;
        await using var app = await StartAsync(postgres, maker, settings);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);

        var units = (await UnitsAsync(app, owner)).GetProperty("units").EnumerateArray().ToList();
        units.Should().HaveCount(6);
        units.Select(u => u.GetProperty("can").GetRawText()).Should().OnlyHaveUniqueItems();
        ControlIds(units[3]).Should().Equal("power", "mode", "target", "fan");
        ControlIds(units[4]).Should().Equal("power", "mode", "target", "fan", "swingVertical", "offTimer");
        ControlIds(units[5]).Should().Equal("power", "mode", "target", "fan", "swirl", "offTimer", "filterLeft", "fault");
        var changed = await OkAsync(ControlAsync(app, owner, units[0].GetProperty("id").GetString()!, new { target = 20, set = new { offTimer = 45 } }));
        changed.GetProperty("state").GetProperty("offInMinutes").GetInt32().Should().Be(45);
        changed.GetProperty("state").GetProperty("target").GetDecimal().Should().Be(20);
        maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task Production_refuses_the_simulated_provider()
    {
        var settings = Settings();
        settings["Modules:Climate:Provider"] = "Simulated";

        var start = async () =>
        {
            await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { Environment = "Production", Extra = settings });
        };

        (await start.Should().ThrowAsync<Microsoft.Extensions.Options.OptionsValidationException>()).Which.Message.Should().Contain("Modules:Climate");
    }

    private static IEnumerable<string?> ControlIds(JsonElement unit) =>
        unit.GetProperty("controls").EnumerateArray().Select(c => c.GetProperty("id").GetString());

    private static string WithoutTrace(string problem)
    {
        var body = JsonNode.Parse(problem)!.AsObject();
        body.Remove("traceId");
        return body.ToJsonString();
    }

    private static async Task<T> ScalarAsync<T>(TrainingApp app, string sql)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
#pragma warning disable CA2100 // Texto fixo escrito neste arquivo.
        await using var command = new NpgsqlCommand(sql, connection);
#pragma warning restore CA2100
        return (T)(await command.ExecuteScalarAsync(Ct))!;
    }
}
