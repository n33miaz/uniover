using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>A connection without a country: the server finds where the account is.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateCountryTests(PostgresFixture postgres)
{
    private static Task<HttpResponseMessage> ConnectAsync(TrainingApp app, string bearer) =>
        app.SendAsync(HttpMethod.Put, Base + "/connection", new { token = Token }, bearer);

    private static FakeMaker Only(string country, string otherwise) => new()
    {
        Instead = call => call.Headers["x-country"] == country ? null : FakeMaker.Error(otherwise, HttpStatusCode.Unauthorized),
    };

    private static IEnumerable<string> Asked(FakeMaker maker) =>
        maker.Calls.Where(c => c.Path == "/devices").Select(c => c.Headers["x-country"] + " " + c.Address.Host);

    [Fact]
    public async Task Brazil_is_enough_for_an_account_of_Brazil()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);

        using var response = await ConnectAsync(app, await OwnerAsync(app));

        response.StatusCode.Should().Be(HttpStatusCode.NoContent, await TextAsync(response));
        Asked(maker).Should().Equal("BR api-aic.lgthinq.com");
    }

    [Theory]
    [InlineData("1307")]
    [InlineData("1309")]
    [InlineData("1310")]
    public async Task An_account_of_another_region_is_found_and_kept(string code)
    {
        var maker = Only("KR", code);
        await using var app = await StartAsync(postgres, maker);
        var owner = await OwnerAsync(app);

        using var response = await ConnectAsync(app, owner);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent, await TextAsync(response));
        Asked(maker).Should().Equal("BR api-aic.lgthinq.com", "PT api-eic.lgthinq.com", "KR api-kic.lgthinq.com");
        (await UnitsAsync(app, owner)).GetProperty("connection").GetString().Should().Be("ok");
        maker.Calls.Last().Headers["x-country"].Should().Be("KR", "the country that answered is the one that stays");
    }

    [Fact]
    public async Task A_token_refused_in_every_region_is_refused_once_each()
    {
        var maker = Only("none", "1103");
        await using var app = await StartAsync(postgres, maker);

        await ProblemAsync(ConnectAsync(app, await OwnerAsync(app)), HttpStatusCode.UnprocessableEntity, "climate-token-refused");

        Asked(maker).Should().HaveCount(3);
    }

    [Theory]
    [InlineData("1304", HttpStatusCode.UnprocessableEntity, "climate-terms-pending")]
    [InlineData("1306", HttpStatusCode.TooManyRequests, "climate-busy")]
    [InlineData("2000", HttpStatusCode.BadGateway, "climate-maker-failed")]
    public async Task An_answer_that_is_not_about_the_country_stops_the_search(string code, HttpStatusCode status, string problem)
    {
        var maker = Only("none", code);
        await using var app = await StartAsync(postgres, maker);

        await ProblemAsync(ConnectAsync(app, await OwnerAsync(app)), status, problem);

        Asked(maker).Should().ContainSingle();
    }
}
