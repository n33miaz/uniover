using System.Text.Json;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>
/// The API side of the PC screen drill (<c>apps/web/e2e/pc/pc-screen-drill.spec.ts</c>): the real host on Kestrel with the
/// real clock, a real Postgres, the owner and one paired agent. The drill starts this class, reads <c>api.json</c> from
/// its folder and ends it by creating <c>stop</c> there. Without the folder nothing runs.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PcScreenDrillHost(PostgresFixture postgres)
{
    private const string FolderVariable = "UNIOVER_SCREEN_DRILL_DIR";
    private const string WebRootVariable = "UNIOVER_SCREEN_DRILL_WEBROOT";
    private static readonly TimeSpan _limit = TimeSpan.FromMinutes(15);

    public static bool Asked => !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(FolderVariable));

    [Fact(Skip = "Only the PC screen drill starts this host.", SkipUnless = nameof(Asked))]
    public async Task ServesTheDrill_UntilItSaysStop()
    {
        var cancellation = TestContext.Current.CancellationToken;
        var folder = Environment.GetEnvironmentVariable(FolderVariable)!;

        // The pairing goes through the test server; what the drill talks to is the host below, on the same database.
        TestDatabase database;
        PairedAgent agent;
        string email, password;
        await using (var pairing = await TransportApp.StartAsync(postgres))
        {
            (database, agent) = (pairing.App.Database, pairing.Agent);
            (email, password) = (pairing.App.OwnerEmail, pairing.App.OwnerPassword);
        }

        var settings = new Dictionary<string, string?>
        {
            ["ConnectionStrings:Default"] = database.RuntimeConnection,
            ["Modules:Identity:Jwt:SigningKey"] = IdentityApp.NewKey(),
            ["Modules:Devices:PcScreen:Enabled"] = "true",
        };
        // Not Development: there the placeholder page of the Host comes before the one of the built app.
        await using var factory = new EdgeFactory(
            "Staging", settings, webRoot: Environment.GetEnvironmentVariable(WebRootVariable));
        factory.UseKestrel(0);
        factory.StartServer();

        var address = new Uri(factory.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.First());
        var ready = JsonSerializer.Serialize(new
        {
            url = $"http://localhost:{address.Port}",
            email,
            password,
            agentSlug = agent.Slug,
            agentToken = agent.Token,
        });

        // Renamed into place: the drill never reads half a file.
        var partial = Path.Combine(folder, "api.json.part");
        await File.WriteAllTextAsync(partial, ready, cancellation);
        File.Move(partial, Path.Combine(folder, "api.json"));

        var stop = Path.Combine(folder, "stop");
        var deadline = DateTime.UtcNow + _limit;
        while (!File.Exists(stop))
        {
            if (DateTime.UtcNow > deadline)
            {
                throw new TimeoutException("The drill did not end the host in time.");
            }

            await Task.Delay(200, cancellation);
        }
    }
}
