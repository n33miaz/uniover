using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Npgsql;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>O consumo por aparelho e dia de ponta a ponta, contra a nuvem do fabricante em memória.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateEnergyTests(PostgresFixture postgres)
{
    private const string Module = "module:climate";
    private const string Energy = Base + "/energy";
    private const string Price = Energy + "/price";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Dez de março de 2027, meio-dia em UTC: nove da manhã no fuso padrão do módulo.</summary>
    private static readonly DateTimeOffset Start = new(2027, 3, 10, 12, 0, 0, TimeSpan.Zero);

    private static DateOnly D(int month, int day) => new(2027, month, day);

    private async Task<TrainingApp> StartAtAsync(FakeEnergy energy, DateTimeOffset? now = null)
    {
        var app = await StartAsync(postgres, energy.Maker);
        app.Time!.Advance((now ?? Start) - app.Time.GetUtcNow());
        return app;
    }

    private static async Task<string> ConnectedOwnerAsync(TrainingApp app)
    {
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        return owner;
    }

    private static Task<JsonElement> ReadAsync(TrainingApp app, string bearer) =>
        OkAsync(app.SendAsync(HttpMethod.Get, Energy, bearer: bearer));

    /// <summary>Anda o relógio e entra de novo: a sessão curta do teste não dura dias.</summary>
    private static async Task<JsonElement> ReadLaterAsync(TrainingApp app, TimeSpan later)
    {
        app.Time!.Advance(later);
        return await ReadAsync(app, await OwnerAsync(app));
    }

    private static Dictionary<string, decimal> Days(JsonElement body, string name) =>
        Unit(body, name).GetProperty("days").EnumerateArray().ToDictionary(d => d.GetProperty("day").GetString()!, d => d.GetProperty("wh").GetDecimal());

    private static decimal? Wh(JsonElement body, string name, string field) =>
        Unit(body, name).GetProperty(field) is { ValueKind: JsonValueKind.Number } number ? number.GetDecimal() : null;

    private static string? Text(JsonElement parent, string field) => parent.GetProperty(field).GetString();

    [Fact]
    public async Task With_the_module_off_the_routes_answer_404_and_on_they_ask_for_the_permission()
    {
        await using (var off = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { Extra = TurnedOff }))
        {
            var bearer = await OwnerAsync(off);
            using var read = await off.SendAsync(HttpMethod.Get, Energy, bearer: bearer);
            using var write = await off.SendAsync(HttpMethod.Put, Price, new { price = 1 }, bearer);
            read.StatusCode.Should().Be(HttpStatusCode.NotFound);
            write.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await using var app = await StartAtAsync(new FakeEnergy());
        var guest = await GuestAsync(app, "Alice", 21, "module:shopping");
        foreach (var (bearer, status) in new[] { (null, HttpStatusCode.Unauthorized), (guest, HttpStatusCode.Forbidden) })
        {
            using var read = await app.SendAsync(HttpMethod.Get, Energy, bearer: bearer);
            using var write = await app.SendAsync(HttpMethod.Put, Price, new { price = 1 }, bearer);
            read.StatusCode.Should().Be(status);
            write.StatusCode.Should().Be(status);
        }
    }

    [Fact]
    public async Task Without_a_connection_there_is_no_unit_and_no_call()
    {
        var energy = new FakeEnergy();
        await using var app = await StartAtAsync(energy);

        var body = await ReadAsync(app, await OwnerAsync(app));

        body.GetProperty("units").GetArrayLength().Should().Be(0);
        body.GetProperty("price").ValueKind.Should().Be(JsonValueKind.Null);
        energy.Maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task The_first_reading_of_a_day_makes_one_call_for_each_unit_and_the_next_ones_none()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(2, 3))] = 1000;
        energy.Wh[(FakeMaker.LivingId, D(3, 1))] = 250.5m;
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 700;
        energy.Wh[(FakeMaker.LivingId, D(3, 10))] = 99;
        await using var app = await StartAtAsync(energy);
        var owner = await ConnectedOwnerAsync(app);
        var id = await IdOfAsync(app, owner, "Sala");

        var body = await ReadAsync(app, owner);

        var living = Unit(body, "Sala");
        Text(living, "id").Should().Be(id);
        living.GetProperty("supported").GetBoolean().Should().BeTrue();
        Wh(body, "Sala", "monthWh").Should().Be(950.5m, "hoje ainda não acabou e não entra");
        Wh(body, "Sala", "previousMonthWh").Should().Be(1000);
        Days(body, "Sala").Should().BeEquivalentTo(new Dictionary<string, decimal> { ["2027-02-03"] = 1000, ["2027-03-01"] = 250.5m, ["2027-03-09"] = 700 });
        Text(living, "readUntil").Should().Be("2027-03-09");
        body.TryGetProperty("permission", out var permission).Should().BeTrue();
        permission.ValueKind.Should().Be(JsonValueKind.Null);
        Wh(body, "Quarto", "monthWh").Should().BeNull("sem nenhum dia guardado o mês não é zero");
        energy.AskedOf(FakeMaker.LivingId).Should().Equal("perfil", "20270201-20270309");
        energy.AskedOf(FakeMaker.BedroomId).Should().Equal("perfil", "20270201-20270309");

        var calls = energy.Maker.Calls.Count;
        var again = await ReadLaterAsync(app, TimeSpan.FromHours(14));
        again.GetRawText().Should().Be(body.GetRawText());
        energy.Maker.Calls.Should().HaveCount(calls, "o mesmo dia não faz outra chamada, nem a de estado");
    }

    [Fact]
    public async Task Two_readings_at_the_same_time_make_one_call_for_each_unit()
    {
        var energy = new FakeEnergy();
        await using var app = await StartAtAsync(energy);
        var owner = await ConnectedOwnerAsync(app);

        await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => ReadAsync(app, owner)));

        energy.Asked.Should().HaveCount(4, "um perfil e um consumo para cada aparelho");
    }

    [Fact]
    public async Task A_gap_is_asked_in_one_call_from_the_last_day_kept_and_a_repeated_day_is_replaced()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 300;
        await using var app = await StartAtAsync(energy);
        await ReadAsync(app, await ConnectedOwnerAsync(app));
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 450;
        energy.Wh[(FakeMaker.LivingId, D(3, 10))] = 10;
        energy.Wh[(FakeMaker.LivingId, D(3, 12))] = 40;
        energy.Asked.Clear();

        var body = await ReadLaterAsync(app, TimeSpan.FromDays(3));

        energy.AskedOf(FakeMaker.LivingId).Should().Equal("20270309-20270312");
        Days(body, "Sala").Should().BeEquivalentTo(new Dictionary<string, decimal> { ["2027-03-09"] = 450, ["2027-03-10"] = 10, ["2027-03-12"] = 40 });
        Wh(body, "Sala", "monthWh").Should().Be(500);
        Text(Unit(body, "Sala"), "readUntil").Should().Be("2027-03-12");
    }

    [Fact]
    public async Task When_the_month_changes_the_sums_move_and_no_day_is_lost()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(2, 20))] = 5;
        energy.Wh[(FakeMaker.LivingId, D(3, 30))] = 100;
        await using var app = await StartAtAsync(energy, new(2027, 3, 31, 12, 0, 0, TimeSpan.Zero));
        await ReadAsync(app, await ConnectedOwnerAsync(app));
        energy.Wh[(FakeMaker.LivingId, D(3, 31))] = 20;

        var first = await ReadLaterAsync(app, TimeSpan.FromDays(1));
        Wh(first, "Sala", "monthWh").Should().BeNull("nenhum dia de abril acabou");
        Wh(first, "Sala", "previousMonthWh").Should().Be(120);

        energy.Wh[(FakeMaker.LivingId, D(4, 1))] = 7;
        var second = await ReadLaterAsync(app, TimeSpan.FromDays(1));
        Wh(second, "Sala", "monthWh").Should().Be(7);
        Wh(second, "Sala", "previousMonthWh").Should().Be(120);
        Days(second, "Sala").Keys.Should().Equal("2027-03-30", "2027-03-31", "2027-04-01");
    }

    [Fact]
    public async Task A_day_older_than_thirteen_months_is_erased()
    {
        var energy = new FakeEnergy();
        await using var app = await StartAtAsync(energy);
        var owner = await ConnectedOwnerAsync(app);
        var id = await IdOfAsync(app, owner, "Sala");
        await ScalarAsync<int>(app, $"INSERT INTO climate.energy_days (unit_id, day, wh) VALUES ('{id}', '2026-02-09', 1), ('{id}', '2026-02-10', 1) RETURNING 1");

        await ReadAsync(app, owner);

        (await ScalarAsync<string>(app, "SELECT string_agg(day::text, ',') FROM climate.energy_days")).Should().Be("2026-02-10");
        energy.AskedOf(FakeMaker.LivingId).Should().Equal("perfil", "20260210-20270309");
    }

    [Fact]
    public async Task The_hours_of_a_day_are_added_to_it()
    {
        var energy = new FakeEnergy();
        energy.Instead = call => call.Path.EndsWith("/usage", StringComparison.Ordinal)
            ? FakeEnergy.Json(System.Text.Json.Nodes.JsonNode.Parse(
                """{"response":{"result":{"dataList":[{"energyUsage":80.0,"usedDate":"2027030908"},{"energyUsage":70.0,"usedDate":"2027030909"},{"energyUsage":5,"usedDate":"20270310"}]}}}""")!)
            : null;
        await using var app = await StartAtAsync(energy);

        var body = await ReadAsync(app, await ConnectedOwnerAsync(app));

        Days(body, "Sala").Should().BeEquivalentTo(new Dictionary<string, decimal> { ["2027-03-09"] = 150 });
    }

    [Fact]
    public async Task With_the_maker_offline_the_days_kept_stay_and_a_later_reading_asks_again()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 300;
        await using var app = await StartAtAsync(energy);
        await ReadAsync(app, await ConnectedOwnerAsync(app));
        energy.Instead = _ => throw new HttpRequestException("falha com " + Token);
        energy.Asked.Clear();

        var offline = await ReadLaterAsync(app, TimeSpan.FromDays(1));
        await ReadAsync(app, await OwnerAsync(app));

        Wh(offline, "Sala", "monthWh").Should().Be(300);
        Text(Unit(offline, "Sala"), "readUntil").Should().Be("2027-03-09");
        energy.Asked.Should().HaveCount(2, "logo depois de uma falha nada é chamado");
        energy.Instead = null;
        energy.Wh[(FakeMaker.LivingId, D(3, 10))] = 50;
        var back = await ReadLaterAsync(app, TimeSpan.FromMinutes(2));
        Wh(back, "Sala", "monthWh").Should().Be(350);
        Text(Unit(back, "Sala"), "readUntil").Should().Be("2027-03-10");
        string.Join('\n', app.Logs.Lines.Concat(app.Logs.Scopes)).Should().NotContain(Token).And.NotContain(ApiKey).And.NotContain(FakeMaker.LivingId);
    }

    [Fact]
    public async Task A_unit_never_read_does_not_say_whether_it_has_energy()
    {
        var energy = new FakeEnergy { Instead = _ => FakeMaker.Error("2000", HttpStatusCode.InternalServerError) };
        await using var app = await StartAtAsync(energy);

        var living = Unit(await ReadAsync(app, await ConnectedOwnerAsync(app)), "Sala");

        living.GetProperty("supported").ValueKind.Should().Be(JsonValueKind.Null);
        living.GetProperty("readUntil").ValueKind.Should().Be(JsonValueKind.Null);
        living.GetProperty("monthWh").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Theory]
    [InlineData("1305")]
    [InlineData("1309")]
    public async Task A_token_without_the_permission_says_so_and_a_new_token_is_asked_again(string code)
    {
        var energy = new FakeEnergy { Instead = _ => FakeMaker.Error(code, HttpStatusCode.Forbidden) };
        await using var app = await StartAtAsync(energy);
        var owner = await ConnectedOwnerAsync(app);

        var body = await ReadAsync(app, owner);

        Text(body, "permission").Should().Be("missing");
        body.GetProperty("units").GetArrayLength().Should().Be(2);
        body.GetRawText().Should().NotContain("detalhe-do-fabricante").And.NotContain(FakeMaker.LivingId);
        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("ok", "o resto do módulo segue");
        var asked = energy.Asked.Count;
        Text(await ReadLaterAsync(app, TimeSpan.FromHours(2)), "permission").Should().Be("missing");
        energy.Asked.Should().HaveCount(asked);

        energy.Instead = null;
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 60;
        var allowed = await ReadAsync(app, await ConnectedOwnerAsync(app));
        allowed.GetProperty("permission").ValueKind.Should().Be(JsonValueKind.Null);
        Wh(allowed, "Sala", "monthWh").Should().Be(60);
    }

    [Fact]
    public async Task A_unit_without_energy_says_so_and_is_asked_only_once()
    {
        var energy = new FakeEnergy();
        energy.WithoutEnergy.Add(FakeMaker.BedroomId);
        await using var app = await StartAtAsync(energy);
        await ReadAsync(app, await ConnectedOwnerAsync(app));

        var body = await ReadLaterAsync(app, TimeSpan.FromDays(1));

        var bedroom = Unit(body, "Quarto");
        bedroom.GetProperty("supported").GetBoolean().Should().BeFalse();
        bedroom.GetProperty("monthWh").ValueKind.Should().Be(JsonValueKind.Null);
        bedroom.GetProperty("days").GetArrayLength().Should().Be(0);
        energy.AskedOf(FakeMaker.BedroomId).Should().Equal("perfil");
        energy.AskedOf(FakeMaker.LivingId).Count(a => a == "perfil").Should().Be(1);
    }

    [Fact]
    public async Task After_too_many_calls_the_whole_module_waits()
    {
        var energy = new FakeEnergy { Instead = _ => FakeMaker.Error("1306", HttpStatusCode.TooManyRequests) };
        await using var app = await StartAtAsync(energy);
        var owner = await ConnectedOwnerAsync(app);
        await ReadAsync(app, owner);
        var calls = energy.Maker.Calls.Count;
        app.Time!.Advance(TimeSpan.FromSeconds(30));

        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("busy");
        await ReadAsync(app, owner);
        energy.Maker.Calls.Should().HaveCount(calls);

        energy.Instead = null;
        app.Time.Advance(TimeSpan.FromSeconds(31));
        Text(Unit(await ReadAsync(app, owner), "Sala"), "readUntil").Should().Be("2027-03-09");
    }

    [Fact]
    public async Task The_price_goes_from_one_cent_to_ten_and_null_erases_it()
    {
        await using var app = await StartAtAsync(new FakeEnergy());
        var owner = await OwnerAsync(app);
        using (var unconnected = await app.SendAsync(HttpMethod.Put, Price, new { price = 0.9 }, owner))
        {
            unconnected.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await ConnectedAsync(app, owner);
        foreach (var price in new[] { 0.01m, 10m, 0.9876m })
        {
            await SetPriceAsync(app, owner, price);
            (await ReadAsync(app, owner)).GetProperty("price").GetDecimal().Should().Be(price);
        }

        foreach (var price in new[] { 0m, -1m, 0.0099m, 10.0001m, 0.12345m })
        {
            await ProblemAsync(app.SendAsync(HttpMethod.Put, Price, new { price }, owner), HttpStatusCode.BadRequest, "validation-failed");
        }

        await ConnectedAsync(app, owner);
        (await ReadAsync(app, owner)).GetProperty("price").GetDecimal().Should().Be(0.9876m, "trocar o token não apaga o preço");
        await SetPriceAsync(app, owner, null);
        (await ReadAsync(app, owner)).GetProperty("price").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public async Task Another_account_sees_only_its_own_units_and_price()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 300;
        await using var app = await StartAtAsync(energy);
        var alice = await GuestAsync(app, "Alice", 22, Module);
        var bruno = await GuestAsync(app, "Bruno", 23, Module);
        await ConnectedAsync(app, alice);
        await SetPriceAsync(app, alice, 1.5m);
        var ofAlice = await ReadAsync(app, alice);

        (await ReadAsync(app, bruno)).GetProperty("units").GetArrayLength().Should().Be(0);
        await ConnectedAsync(app, bruno);
        energy.Wh.Clear();
        var ofBruno = await ReadAsync(app, bruno);

        ofBruno.GetProperty("price").ValueKind.Should().Be(JsonValueKind.Null);
        Days(ofBruno, "Sala").Should().BeEmpty();
        Text(Unit(ofBruno, "Sala"), "id").Should().NotBe(Text(Unit(ofAlice, "Sala"), "id"));
        (await ReadAsync(app, alice)).GetRawText().Should().Be(ofAlice.GetRawText());
    }

    [Fact]
    public async Task Disconnecting_erases_the_days_and_the_price()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 300;
        await using var app = await StartAtAsync(energy);
        var owner = await ConnectedOwnerAsync(app);
        await SetPriceAsync(app, owner, 1);
        await ReadAsync(app, owner);
        (await KeptAsync(app)).Should().Be(1);

        using var gone = await app.SendAsync(HttpMethod.Delete, Base + "/connection", bearer: owner);

        gone.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await KeptAsync(app)).Should().Be(0);
        var body = await ReadAsync(app, owner);
        body.GetProperty("units").GetArrayLength().Should().Be(0);
        body.GetProperty("price").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public async Task A_paused_account_keeps_its_days_and_a_removed_one_loses_them()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, D(3, 9))] = 300;
        await using var app = await StartAtAsync(energy);
        var owner = await OwnerAsync(app);
        var guest = await app.NewGuestAsync("Alice", [Module], 24);
        await ConnectedAsync(app, guest.Login.AccessToken);
        await ReadAsync(app, guest.Login.AccessToken);

        foreach (var (action, kept) in new[] { ("pause", 1L), ("resume", 1L), ("revoke", 0L) })
        {
            using var done = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/{action}", null, owner);
            done.StatusCode.Should().Be(HttpStatusCode.NoContent, action);
            (await KeptAsync(app)).Should().Be(kept, action);
        }
    }

    [Fact]
    public async Task The_simulated_provider_shows_energy_for_the_units_that_count_it()
    {
        var energy = new FakeEnergy();
        var settings = Settings();
        settings["Modules:Climate:Provider"] = "Simulated";
        await using var app = await StartAsync(postgres, energy.Maker, settings);
        var owner = await ConnectedOwnerAsync(app);

        var units = (await ReadAsync(app, owner)).GetProperty("units").EnumerateArray().ToList();

        units.Should().ContainSingle(u => !u.GetProperty("supported").GetBoolean());
        units.Where(u => u.GetProperty("supported").GetBoolean()).Should().OnlyContain(u => u.GetProperty("days").GetArrayLength() > 0);
        energy.Maker.Calls.Should().BeEmpty();
    }

    private static async Task SetPriceAsync(TrainingApp app, string bearer, decimal? price)
    {
        using var response = await app.SendAsync(HttpMethod.Put, Price, new { price }, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.NoContent, await TextAsync(response));
    }

    private static Task<long> KeptAsync(TrainingApp app) => ScalarAsync<long>(app, "SELECT count(*) FROM climate.energy_days");

    private static async Task<T> ScalarAsync<T>(TrainingApp app, string sql)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
#pragma warning disable CA2100 // Texto fixo escrito neste arquivo, com um id gerado pela API.
        await using var command = new NpgsqlCommand(sql, connection);
#pragma warning restore CA2100
        return (T)(await command.ExecuteScalarAsync(Ct))!;
    }
}
