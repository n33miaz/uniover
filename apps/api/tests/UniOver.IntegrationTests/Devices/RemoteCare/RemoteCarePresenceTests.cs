using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// Testes de eventos de presença: não vazam detalhes do computador.
/// </summary>
public sealed class RemoteCarePresenceTests : RemoteCareTestBase
{
    private readonly PostgresFixture _postgres;

    public RemoteCarePresenceTests(PostgresFixture postgres)
    {
        _postgres = postgres;
    }

    [Fact]
    public async Task Presence_EventsNeverCarryTheComputerDetails()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, Logs);

        var json = JsonSerializer.Serialize(app.Presence.All());

        json.Should().NotContain("192.168.0.20").And.NotContain("Windows 11");
    }
}
