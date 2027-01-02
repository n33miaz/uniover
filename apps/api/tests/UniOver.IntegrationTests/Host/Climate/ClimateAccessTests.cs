using System.Net;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.Modules.Climate.Features;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>What happens to the stored token when the access of the person changes: only a module that is really gone erases it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateAccessTests(PostgresFixture postgres)
{
    private const string Module = "module:climate";
    private const string Shopping = "module:shopping";

    private static readonly DateTimeOffset Start = new(2027, 3, 10, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Alice with the module, connected, with units, a day of energy and a price.</summary>
    private async Task<(TrainingApp App, GuestSession Alice)> ConnectedAliceAsync()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, new DateOnly(2027, 3, 9))] = 300;
        var app = await StartAsync(postgres, energy.Maker);
        app.Time!.Advance(Start - app.Time.GetUtcNow());
        var alice = await app.NewGuestAsync("Alice", [Module, Shopping], 61);
        await ConnectedAsync(app, alice.Login.AccessToken);
        await OkAsync(app.SendAsync(HttpMethod.Get, Base + "/energy", bearer: alice.Login.AccessToken));
        using var price = await app.SendAsync(HttpMethod.Put, Base + "/energy/price", new { price = 1 }, alice.Login.AccessToken);
        price.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await KeptAsync(app)).Should().Be("1 2 1");
        return (app, alice);
    }

    /// <summary>How many connections (each one with its token and price), units and days of energy are stored.</summary>
    private static async Task<string> KeptAsync(TrainingApp app)
    {
        await using var connection = new NpgsqlConnection(app.Database.OwnerConnection);
        await connection.OpenAsync(Ct);
        await using var command = new NpgsqlCommand(
            "SELECT concat_ws(' ', (SELECT count(*) FROM climate.connections), (SELECT count(*) FROM climate.units), (SELECT count(*) FROM climate.energy_days))",
            connection);
        return (string)(await command.ExecuteScalarAsync(Ct))!;
    }

    private static async Task ChangeAsync(TrainingApp app, GuestSession person, string action)
    {
        using var done = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{person.UserId}/{action}", null, await OwnerAsync(app));
        done.StatusCode.Should().Be(HttpStatusCode.NoContent, action);
    }

    private static async Task SetPermissionsAsync(TrainingApp app, GuestSession person, params string[] permissions)
    {
        var owner = await app.LoginAsync();
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterPasskeyAsync(owner, authenticator);
        await app.ConfirmAsync(owner, authenticator, StepUpActions.PermissionsChange);
        using var done = await app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{person.UserId}/permissions", new { permissions }, owner.AccessToken);
        done.StatusCode.Should().Be(HttpStatusCode.OK, await TextAsync(done));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Taking_the_module_away_erases_the_token(bool paused)
    {
        var (app, alice) = await ConnectedAliceAsync();
        await using var scope = app;
        if (paused)
        {
            await ChangeAsync(app, alice, "pause");
        }

        await SetPermissionsAsync(app, alice, Shopping);

        (await KeptAsync(app)).Should().Be("0 0 0");
    }

    [Fact]
    public async Task Taking_another_module_away_keeps_it()
    {
        var (app, alice) = await ConnectedAliceAsync();
        await using var scope = app;

        await SetPermissionsAsync(app, alice, Module);

        (await KeptAsync(app)).Should().Be("1 2 1");
    }

    [Fact]
    public async Task A_pause_keeps_it()
    {
        var (app, alice) = await ConnectedAliceAsync();
        await using var scope = app;

        await ChangeAsync(app, alice, "pause");
        (await KeptAsync(app)).Should().Be("1 2 1");
        await ChangeAsync(app, alice, "resume");
        (await KeptAsync(app)).Should().Be("1 2 1");
    }

    /// <summary>The limits of use send the same notice as a module that was taken away, with the permission still stored.</summary>
    [Fact]
    public async Task A_temporary_closure_keeps_it()
    {
        var (app, alice) = await ConnectedAliceAsync();
        await using var scope = app;
        await using var services = app.Services.CreateAsyncScope();

        foreach (var listener in services.ServiceProvider.GetServices<IUserAccessListener>())
        {
            await listener.ChangedAsync(new UserAccessChange(alice.UserId, UserAccessChangeKind.ModuleRemoved, Module: Module), Ct);
        }

        (await KeptAsync(app)).Should().Be("1 2 1");

        // A paused account also answers that it does not keep the module. It matters only if the limits can close this one.
        UsageRules.Modules.Should().NotContain(
            Module, "with limits of use in this module the listener has to tell a pause from a permission that was taken away");
    }

    [Fact]
    public async Task Removing_the_account_erases_it()
    {
        var (app, alice) = await ConnectedAliceAsync();
        await using var scope = app;

        await ChangeAsync(app, alice, "revoke");

        (await KeptAsync(app)).Should().Be("0 0 0");
    }

    /// <summary>A request that passed the door just before the module was taken away does not leave a token behind.</summary>
    [Fact]
    public async Task A_connection_asks_for_the_module_again_before_it_is_stored()
    {
        var maker = new FakeMaker();
        await using var app = await StartAsync(postgres, maker);
        var bruno = await app.NewGuestAsync("Bruno", [Shopping], 62);
        await using var services = app.Services.CreateAsyncScope();

        var result = await services.ServiceProvider.GetRequiredService<ClimateService>().ConnectAsync(bruno.UserId, Token, ["BR"], Ct);

        result.Outcome.Should().Be(ClimateOutcome.NotFound);
        maker.Calls.Should().BeEmpty();
        (await KeptAsync(app)).Should().Be("0 0 0");
    }
}
