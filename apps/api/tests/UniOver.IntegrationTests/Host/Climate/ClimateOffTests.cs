using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>Desligar tudo de uma vez: uma leitura, um comando por aparelho ligado e uma resposta para cada um.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateOffTests(PostgresFixture postgres)
{
    private const string TurnOff = """{"operation":{"airConOperationMode":"POWER_OFF"}}""";

    [Fact]
    public async Task Every_unit_that_is_on_is_turned_off_with_one_reading()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Calls.Clear();

        var results = await OffAsync(app, owner);

        results.Should().Equal("off", "off");
        ShouldSend(maker, TurnOff, TurnOff);
        maker.Controls.Select(c => c.Path).Should().Equal($"/devices/{FakeMaker.LivingId}/control", $"/devices/{FakeMaker.BedroomId}/control");
        maker.Calls.Count(c => c.Path == "/devices").Should().Be(1);
        maker.Calls.Count(c => c.Path.EndsWith("/state", StringComparison.Ordinal)).Should().Be(2, "uma leitura por aparelho, antes dos comandos");
    }

    [Fact]
    public async Task The_next_reading_already_shows_them_off_and_asks_the_maker_nothing()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        await OffAsync(app, owner);
        var calls = maker.Calls.Count;

        var units = (await UnitsAsync(app, owner)).GetProperty("units").EnumerateArray().ToList();

        units.Should().OnlyContain(u => !u.GetProperty("state").GetProperty("power").GetBoolean());
        maker.Calls.Should().HaveCount(calls);
    }

    [Fact]
    public async Task With_none_on_nothing_is_sent()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        await OffAsync(app, owner);
        app.Time!.Advance(TimeSpan.FromSeconds(30));
        maker.Calls.Clear();

        (await OffAsync(app, owner)).Should().Equal("already", "already");

        maker.Controls.Should().BeEmpty();
    }

    [Fact]
    public async Task A_unit_without_connection_is_skipped_and_the_others_are_turned_off()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = call => call.Path == $"/devices/{FakeMaker.LivingId}/state" ? FakeMaker.Error("1222") : null;

        (await OffAsync(app, owner)).Should().Equal("offline", "off");

        maker.Controls.Should().ContainSingle().Which.Path.Should().Be($"/devices/{FakeMaker.BedroomId}/control");
    }

    [Theory]
    [InlineData("1222", "offline")]
    [InlineData("2208", "failed")]
    public async Task A_unit_that_refuses_is_named_and_the_next_one_is_still_turned_off(string code, string result)
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = call => call.Path == $"/devices/{FakeMaker.LivingId}/control" ? FakeMaker.Error(code) : null;

        (await OffAsync(app, owner)).Should().Equal(result, "off");

        maker.Controls.Should().HaveCount(2, "sem segunda tentativa");
    }

    [Theory]
    [InlineData("1306", HttpStatusCode.TooManyRequests)]
    [InlineData("1218", HttpStatusCode.Unauthorized)]
    public async Task When_the_maker_stops_the_account_the_rest_fails_without_a_call(string code, HttpStatusCode status)
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = call => call.Path.EndsWith("/control", StringComparison.Ordinal) ? FakeMaker.Error(code, status) : null;

        (await OffAsync(app, owner)).Should().Equal("failed", "failed");

        maker.Controls.Should().ContainSingle();
    }

    [Fact]
    public async Task A_pause_in_the_middle_keeps_what_was_already_turned_off()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = call =>
            call.Path == $"/devices/{FakeMaker.BedroomId}/control" ? FakeMaker.Error("1306", HttpStatusCode.TooManyRequests) : null;

        (await OffAsync(app, owner)).Should().Equal("off", "failed");

        var body = await UnitsAsync(app, owner);
        body.GetProperty("connection").GetString().Should().Be("busy");
        Unit(body, "Sala").GetProperty("state").GetProperty("power").GetBoolean().Should().BeFalse();
        Unit(body, "Quarto").GetProperty("state").GetProperty("power").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task During_a_pause_nothing_is_called_and_the_answer_says_how_long_to_wait()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        await UnitsAsync(app, owner);
        maker.Instead = _ => FakeMaker.Error("1306", HttpStatusCode.TooManyRequests);
        app.Time!.Advance(TimeSpan.FromSeconds(10));
        await UnitsAsync(app, owner);
        var calls = maker.Calls.Count;

        using var refused = await app.SendAsync(HttpMethod.Post, Base + "/units/off", bearer: owner);

        refused.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        refused.Headers.RetryAfter!.Delta.Should().Be(TimeSpan.FromSeconds(60));
        maker.Calls.Should().HaveCount(calls);
    }

    [Fact]
    public async Task When_the_units_cannot_be_read_nothing_is_sent()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);
        await ConnectedAsync(app, owner);
        maker.Instead = _ => FakeMaker.Error("2000");

        await ProblemAsync(
            app.SendAsync(HttpMethod.Post, Base + "/units/off", bearer: owner), HttpStatusCode.BadGateway, "climate-maker-failed");

        maker.Controls.Should().BeEmpty();
    }

    [Fact]
    public async Task The_units_of_another_account_are_never_touched()
    {
        // Cada conta tem o token dela: o fabricante de mentira separa os comandos por ele.
        const string OtherToken = "outro-token-de-mentira-9876";
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var first = await GuestAsync(app, "Primeira", 21, "module:climate");
        var second = await GuestAsync(app, "Segunda", 22, "module:climate");
        await ConnectedAsync(app, first);
        using (var connected = await ConnectAsync(app, second, OtherToken))
        {
            connected.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var ofSecond = (await UnitsAsync(app, second)).GetProperty("units").EnumerateArray().Select(Id).ToList();

        var body = await OkAsync(app.SendAsync(HttpMethod.Post, Base + "/units/off", bearer: first));

        body.GetProperty("units").EnumerateArray().Select(Id).Should().HaveCount(2).And.NotIntersectWith(ofSecond);
        maker.Controls.Should().HaveCount(2).And.OnlyContain(c => c.Headers["authorization"] == "Bearer " + Token);

        // Quem não conectou nada não tem o que desligar, nem sendo o dono do sistema.
        (await OffAsync(app, await OwnerAsync(app))).Should().BeEmpty();
        maker.Controls.Should().HaveCount(2);
    }

    private static string Id(JsonElement unit) => unit.GetProperty("id").GetString()!;

    /// <summary>O resultado de cada aparelho, na ordem em que a lista os mostra.</summary>
    private static async Task<List<string>> OffAsync(TrainingApp app, string bearer)
    {
        var body = await OkAsync(app.SendAsync(HttpMethod.Post, Base + "/units/off", bearer: bearer));
        return [.. body.GetProperty("units").EnumerateArray().Select(u => u.GetProperty("result").GetString()!)];
    }
}
