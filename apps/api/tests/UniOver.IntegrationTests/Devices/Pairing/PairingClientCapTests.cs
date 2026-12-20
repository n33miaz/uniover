using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.Pairing;

/// <summary>
/// The pairing start route is anonymous: one client (one IP, or one machine id when sent) must not be able to take every
/// open slot and keep other people from pairing.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PairingClientCapTests(PostgresFixture postgres)
{
    private const string StartUrl = "/api/v1/devices/pairing/start";
    private const string Flooder = "203.0.113.50";
    private const string Legitimate = "198.51.100.20";

    private static readonly DevicesAppOptions DefaultLimits = new() { RequireStepUp = false, ForwardedHeaders = true };

    [Fact]
    public async Task Start_FloodFromOneClient_IsAnswered429_AndAnotherClientCanStillPair()
    {
        await using var app = await DevicesApp.StartAsync(postgres, DefaultLimits);

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 8; i++)
        {
            using var response = await app.SendAsync(
                HttpMethod.Post, StartUrl, new { agentName = $"Flood {i}", platform = "windows", agentVersion = "1" }, forwardedFor: Flooder);
            statuses.Add(response.StatusCode);
            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                response.Headers.RetryAfter.Should().NotBeNull();
                (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/too-many-pairings");
            }
        }

        statuses.Take(2).Should().AllBeEquivalentTo(HttpStatusCode.OK, "the default per-client cap is 2");
        statuses.Skip(2).Should().AllBeEquivalentTo(HttpStatusCode.TooManyRequests);

        var other = await app.StartAsync("PC Escritorio", forwardedFor: Legitimate);
        other.PairingId.Should().NotBeEmpty();
    }

    [Fact]
    public async Task Start_SameMachineIdFromManyAddresses_IsCappedPerMachine()
    {
        await using var app = await DevicesApp.StartAsync(postgres, DefaultLimits);
        var machineHash = new string('a', 64);

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 4; i++)
        {
            using var response = await app.SendAsync(
                HttpMethod.Post, StartUrl, new { agentName = $"Mesmo PC {i}", platform = "windows", agentVersion = "1", machineHash },
                forwardedFor: $"192.0.2.{10 + i}");
            statuses.Add(response.StatusCode);
        }

        statuses.Should().Equal(HttpStatusCode.OK, HttpStatusCode.OK, HttpStatusCode.TooManyRequests, HttpStatusCode.TooManyRequests);

        var other = await app.StartAsync("Outro PC", forwardedFor: "192.0.2.99");
        other.PairingId.Should().NotBeEmpty();
    }

    [Fact]
    public async Task Start_ClientAtItsCap_GetsASlotBackWhenItsPairingsExpire()
    {
        await using var app = await DevicesApp.StartAsync(postgres, DefaultLimits);
        await app.StartAsync("Um", forwardedFor: Flooder);
        await app.StartAsync("Dois", forwardedFor: Flooder);

        using (var refused = await app.SendAsync(
            HttpMethod.Post, StartUrl, new { agentName = "Tres", platform = "windows", agentVersion = "1" }, forwardedFor: Flooder))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        }

        app.Time.Advance(TimeSpan.FromMinutes(11));
        var again = await app.StartAsync("Tres", forwardedFor: Flooder);
        again.PairingId.Should().NotBeEmpty();
    }

    [Fact]
    public async Task Start_PerClientCapIsAParameter()
    {
        await using var app = await DevicesApp.StartAsync(
            postgres, new DevicesAppOptions { RequireStepUp = false, ForwardedHeaders = true, MaxActivePerClient = 3 });

        for (var i = 0; i < 3; i++)
        {
            await app.StartAsync($"PC {i}", forwardedFor: Flooder);
        }

        using var refused = await app.SendAsync(
            HttpMethod.Post, StartUrl, new { agentName = "PC 3", platform = "windows", agentVersion = "1" }, forwardedFor: Flooder);
        refused.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }
}
