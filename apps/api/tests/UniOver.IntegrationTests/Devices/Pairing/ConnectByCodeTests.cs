using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.Pairing;

/// <summary>Uma leitura do QR conecta o computador que a pessoa está instalando; o código que outra pessoa mandou, nunca.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ConnectByCodeTests(PostgresFixture postgres)
{
    private const string Home = "203.0.113.10";
    private const string Away = "198.51.100.7";
    private static readonly DevicesAppOptions Real = new() { ForwardedHeaders = true, PairingPermitted = 200, RequireStepUp = true };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task OpenPageAsync(DevicesApp app, LoggedIn login, string ip = Home)
    {
        using var response = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/connect/sessions", bearer: login.AccessToken, forwardedFor: ip);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private static Task<HttpResponseMessage> ReadQrAsync(DevicesApp app, LoggedIn login, string code, string ip = Home) =>
        app.SendAsync(HttpMethod.Post, "/api/v1/devices/pairing/connect", new { userCode = code }, login.AccessToken, ip);

    private static async Task<int> AgentsAsync(DevicesApp app)
    {
        await using var db = app.Db();
        return await db.Agents.CountAsync(Ct);
    }

    private static async Task ShouldAskAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("pairing-confirmation-required");
    }

    [Fact]
    public async Task OneReading_ConnectsTheComputerBeingInstalled_AndReadingAgainRepeatsNothing()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Real);
        var owner = await app.LoginAsync();
        await OpenPageAsync(app, owner);
        var started = await app.StartAsync("PC da Sala", forwardedFor: Home);

        using var first = await ReadQrAsync(app, owner, started.UserCode);
        using var again = await ReadQrAsync(app, owner, started.UserCode);

        first.StatusCode.Should().Be(HttpStatusCode.OK);
        var id = (await DevicesApp.JsonAsync(first)).GetProperty("id").GetGuid();
        (await DevicesApp.JsonAsync(again)).GetProperty("id").GetGuid().Should().Be(id);
        (await AgentsAsync(app)).Should().Be(1);
    }

    [Fact]
    public async Task ACodeSentBySomeoneElse_NeverConnectsTheirComputer()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Real);
        var owner = await app.LoginAsync();
        var theirs = await app.StartAsync("PC de Outro", forwardedFor: Away);

        // Sem nada em instalação, com uma instalação em curso, e com o código lido de fora de casa: sempre pergunta.
        await ShouldAskAsync(await ReadQrAsync(app, owner, theirs.UserCode, Away));
        await OpenPageAsync(app, owner);
        await ShouldAskAsync(await ReadQrAsync(app, owner, theirs.UserCode));
        await ShouldAskAsync(await ReadQrAsync(app, owner, theirs.UserCode, Away));

        (await AgentsAsync(app)).Should().Be(0);
    }

    [Fact]
    public async Task WithoutAnOpenInstallation_TheSameHomeStillAsks()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Real);
        var owner = await app.LoginAsync();
        var guest = await app.NewGuestAsync();
        await OpenPageAsync(app, guest.Login);
        var started = await app.StartAsync(forwardedFor: Home);

        await ShouldAskAsync(await ReadQrAsync(app, owner, started.UserCode));

        (await AgentsAsync(app)).Should().Be(0);
    }

    [Fact]
    public async Task AnExpiredCode_IsNotFound()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Real);
        var owner = await app.LoginAsync();
        await OpenPageAsync(app, owner);
        var started = await app.StartAsync(forwardedFor: Home);
        app.Time.Advance(TimeSpan.FromMinutes(11));

        using var response = await ReadQrAsync(app, await app.LoginAsync(), started.UserCode);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Undo_RevokesWhatThePersonJustConnected_AndOnlyThat()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Real);
        var guest = await app.NewGuestAsync();
        var other = await app.NewGuestAsync(label: "Outra");
        await OpenPageAsync(app, guest.Login);
        var started = await app.StartAsync(forwardedFor: Home);
        using var connected = await ReadQrAsync(app, guest.Login, started.UserCode);
        var id = (await DevicesApp.JsonAsync(connected)).GetProperty("id").GetGuid();

        (await app.SendAsync(HttpMethod.Post, $"/api/v1/devices/connect/undo/{id}", bearer: other.Login.AccessToken))
            .StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await app.SendAsync(HttpMethod.Post, $"/api/v1/devices/connect/undo/{id}", bearer: guest.Login.AccessToken))
            .StatusCode.Should().Be(HttpStatusCode.NoContent);

        using var poll = await app.PollRawAsync(started.PairingId, started.DeviceCode);
        poll.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await using var db = app.Db();
        (await db.Agents.SingleAsync(Ct)).RevokedAt.Should().NotBeNull();
        (await db.PairingAudit.CountAsync(a => a.Event == PairingEvents.AgentRevoked, Ct)).Should().Be(1);
    }
}
