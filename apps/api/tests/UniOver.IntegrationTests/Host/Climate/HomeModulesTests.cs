using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>What the repository turns on by itself, and who reaches it: no value is typed in the host.</summary>
[Collection(PostgresGroup.Name)]
public sealed class HomeModulesTests(PostgresFixture postgres)
{
    private const string Units = Base + "/units";
    private const string Robots = "/api/v1/vacuum/robots";

    private static async Task<HttpStatusCode> StatusAsync(TrainingApp app, string path, string? bearer)
    {
        using var response = await app.SendAsync(HttpMethod.Get, path, bearer: bearer);
        return response.StatusCode;
    }

    [Fact]
    public async Task Both_modules_are_on_with_the_repository_settings()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var owner = await OwnerAsync(app);

        (await StatusAsync(app, Units, owner)).Should().Be(HttpStatusCode.OK);
        (await StatusAsync(app, Robots, owner)).Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData("Modules:Climate:Enabled", Units, Robots)]
    [InlineData("Modules:Vacuum:Enabled", Robots, Units)]
    public async Task An_environment_value_of_false_turns_a_module_off(string setting, string off, string on)
    {
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions
        {
            Extra = new Dictionary<string, string?> { [setting] = "false" },
        });
        var owner = await OwnerAsync(app);

        (await StatusAsync(app, off, owner)).Should().Be(HttpStatusCode.NotFound);
        (await StatusAsync(app, on, owner)).Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Nobody_but_the_owner_has_the_modules_by_default()
    {
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { FakeClock = true });
        var guest = (await app.NewGuestAsync("Alice", ["module:shopping"], 31)).Login.AccessToken;
        var withoutList = (await app.NewGuestAsync("Bruno", null, 32)).Login.AccessToken;

        foreach (var path in new[] { Units, Robots })
        {
            (await StatusAsync(app, path, guest)).Should().Be(HttpStatusCode.Forbidden, path);
            (await StatusAsync(app, path, withoutList)).Should().Be(HttpStatusCode.Forbidden, path);
            (await StatusAsync(app, path, await OwnerAsync(app))).Should().Be(HttpStatusCode.OK, path);
        }
    }
}
