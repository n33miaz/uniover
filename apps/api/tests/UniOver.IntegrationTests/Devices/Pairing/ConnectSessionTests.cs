using System.Diagnostics;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.Pairing;

/// <summary>
/// A página de conectar com a conta aberta e o programa do mesmo computador se ligam por um bilhete curto, sem código nem
/// confirmação, e cada tela sabe na hora qual computador saiu daquela instalação.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class ConnectSessionTests(PostgresFixture postgres)
{
    private const string Sessions = "/api/v1/devices/connect/sessions";
    private const string Home = "203.0.113.10";
    private static readonly DevicesAppOptions Roomy = new() { ForwardedHeaders = true, PairingPermitted = 200, RequireStepUp = false };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<Guid> OpenAsync(DevicesApp app, LoggedIn login, string ip = Home)
    {
        using var response = await app.SendAsync(HttpMethod.Post, Sessions, bearer: login.AccessToken, forwardedFor: ip);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static Task<HttpResponseMessage> TicketRawAsync(DevicesApp app, LoggedIn login, Guid session) =>
        app.SendAsync(HttpMethod.Post, $"{Sessions}/{session}/ticket", bearer: login.AccessToken);

    private static async Task<string> TicketAsync(DevicesApp app, LoggedIn login, Guid session)
    {
        using var response = await TicketRawAsync(app, login, session);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("ticket").GetString()!;
    }

    private static Task<HttpResponseMessage> ClaimAsync(DevicesApp app, Started started, string ticket, string? deviceCode = null) =>
        app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/claim",
            new { pairingId = started.PairingId, deviceCode = deviceCode ?? started.DeviceCode, ticket });

    private static Task<HttpResponseMessage> StatusAsync(DevicesApp app, LoggedIn login, Guid session, int wait = 0) =>
        app.SendAsync(HttpMethod.Get, $"{Sessions}/{session}?wait={wait}", bearer: login.AccessToken);

    [Fact]
    public async Task TheSignedInPage_ConnectsItsOwnComputer_WithoutCodeOrConfirmation()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy with { RequireStepUp = true });
        var owner = await app.LoginAsync();
        var session = await OpenAsync(app, owner);
        var started = await app.StartAsync("PC da Sala", forwardedFor: Home);

        using var claimed = await ClaimAsync(app, started, await TicketAsync(app, owner, session));

        claimed.StatusCode.Should().Be(HttpStatusCode.OK);
        using var poll = await app.PollRawAsync(started.PairingId, started.DeviceCode);
        var body = await DevicesApp.JsonAsync(poll);
        body.GetProperty("status").GetString().Should().Be("approved");
        body.GetProperty("agentName").GetString().Should().Be("PC da Sala");
        using var status = await StatusAsync(app, owner, session);
        var computer = (await DevicesApp.JsonAsync(status)).GetProperty("computer");
        computer.GetProperty("name").GetString().Should().Be("PC da Sala");

        await using var db = app.Db();
        var agent = await db.Agents.SingleAsync(Ct);
        computer.GetProperty("id").GetGuid().Should().Be(agent.Id);
        (await db.PairingAudit.SingleAsync(a => a.Event == PairingEvents.Approved, Ct)).UserId.Should().Be(agent.PairedBy);
    }

    [Fact]
    public async Task TheWaitingPageAndAgent_AnswerAsSoonAsTheComputerIsConnected()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy);
        var owner = await app.LoginAsync();
        var session = await OpenAsync(app, owner);
        var started = await app.StartAsync(forwardedFor: Home);
        var ticket = await TicketAsync(app, owner, session);
        var page = StatusAsync(app, owner, session, wait: 25);
        var agent = app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/poll",
            new { pairingId = started.PairingId, deviceCode = started.DeviceCode, wait = 25 });
        await Task.Delay(500, Ct);
        page.IsCompleted.Should().BeFalse();
        agent.IsCompleted.Should().BeFalse();

        var watch = Stopwatch.StartNew();
        using var claimed = await ClaimAsync(app, started, ticket);
        using var onPage = await page.WaitAsync(TimeSpan.FromSeconds(10), Ct);
        using var onAgent = await agent.WaitAsync(TimeSpan.FromSeconds(10), Ct);
        watch.Stop();

        (await DevicesApp.JsonAsync(onPage)).GetProperty("status").GetString().Should().Be("connected");
        (await DevicesApp.JsonAsync(onAgent)).GetProperty("status").GetString().Should().Be("approved");
        watch.Elapsed.Should().BeLessThan(TimeSpan.FromSeconds(2));
        TestContext.Current.TestOutputHelper?.WriteLine($"approval to both screens: {watch.ElapsedMilliseconds} ms");
    }

    [Fact]
    public async Task ATicket_IsSpentOnce_ExpiresAndNeedsTheSecretOfThePairing()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy);
        var owner = await app.LoginAsync();
        var session = await OpenAsync(app, owner);
        var first = await app.StartAsync("PC A", forwardedFor: Home);
        var second = await app.StartAsync("PC B", forwardedFor: Home);

        var stale = await TicketAsync(app, owner, session);
        app.Time.Advance(TimeSpan.FromSeconds(61));
        (await ClaimAsync(app, first, stale)).StatusCode.Should().Be(HttpStatusCode.NotFound);

        var ticket = await TicketAsync(app, owner, session);
        (await ClaimAsync(app, first, ticket, second.DeviceCode)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ClaimAsync(app, first, ticket)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await ClaimAsync(app, second, ticket)).StatusCode.Should().Be(HttpStatusCode.NotFound);

        // A instalação já tem o computador dela: nenhum outro bilhete sai.
        (await TicketRawAsync(app, owner, session)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        await using var db = app.Db();
        (await db.Agents.CountAsync(Ct)).Should().Be(1);
    }

    [Fact]
    public async Task TwoInstallations_AtTheSameTime_EachPageSeesOnlyItsOwnComputer()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy);
        var owner = await app.LoginAsync();
        var (pageA, pageB) = (await OpenAsync(app, owner), await OpenAsync(app, owner));
        var (pcA, pcB) = (await app.StartAsync("PC A", forwardedFor: Home), await app.StartAsync("PC B", forwardedFor: Home));

        (await ClaimAsync(app, pcB, await TicketAsync(app, owner, pageB))).StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(await StatusAsync(app, owner, pageA))).GetProperty("status").GetString().Should().Be("waiting");
        (await ClaimAsync(app, pcA, await TicketAsync(app, owner, pageA))).StatusCode.Should().Be(HttpStatusCode.OK);

        var a = await DevicesApp.JsonAsync(await StatusAsync(app, owner, pageA));
        var b = await DevicesApp.JsonAsync(await StatusAsync(app, owner, pageB));
        a.GetProperty("computer").GetProperty("name").GetString().Should().Be("PC A");
        b.GetProperty("computer").GetProperty("name").GetString().Should().Be("PC B");
    }

    [Fact]
    public async Task ACodeApprovedOnThePhone_IsTiedToTheOnlyInstallationOfThatHome()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy);
        var owner = await app.LoginAsync();
        var home = await OpenAsync(app, owner);
        var elsewhere = await OpenAsync(app, owner, "198.51.100.7");
        var started = await app.StartAsync(forwardedFor: Home);

        (await app.ApproveRawAsync(owner, started.UserCode)).StatusCode.Should().Be(HttpStatusCode.OK);

        (await DevicesApp.JsonAsync(await StatusAsync(app, owner, home))).GetProperty("status").GetString().Should().Be("connected");
        (await DevicesApp.JsonAsync(await StatusAsync(app, owner, elsewhere))).GetProperty("status").GetString().Should().Be("waiting");
    }

    [Fact]
    public async Task AGuest_ConnectsOnlyHisOwn_AndNobodyReadsAnotherInstallation()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy with { RequireStepUp = true });
        var owner = await app.LoginAsync();
        var guest = await app.NewGuestAsync();
        var session = await OpenAsync(app, guest.Login);
        var started = await app.StartAsync("PC do Convidado", forwardedFor: Home);

        (await StatusAsync(app, owner, session)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await TicketRawAsync(app, owner, session)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await ClaimAsync(app, started, await TicketAsync(app, guest.Login, session))).StatusCode.Should().Be(HttpStatusCode.OK);

        await using var db = app.Db();
        (await db.Agents.SingleAsync(Ct)).PairedBy.Should().Be(guest.UserId);
    }

    [Fact]
    public async Task AGuestWithoutDeviceGrants_ConnectsHisOwnPc_AndAnotherGuestCannotReachIt()
    {
        await using var app = await DevicesApp.StartAsync(postgres, Roomy);
        var alice = await app.NewGuestAsync(["module:training"], "Alice");
        var bruno = await app.NewGuestAsync(["module:training"], "Bruno");
        var session = await OpenAsync(app, alice.Login);
        var started = await app.StartAsync("PC da Alice", forwardedFor: Home);

        (await StatusAsync(app, bruno.Login, session)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await TicketRawAsync(app, bruno.Login, session)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var claimed = await ClaimAsync(app, started, await TicketAsync(app, alice.Login, session));
        claimed.StatusCode.Should().Be(HttpStatusCode.OK);

        await using var db = app.Db();
        var agent = await db.Agents.SingleAsync(Ct);
        agent.PairedBy.Should().Be(alice.UserId);
        using var undo = await app.SendAsync(HttpMethod.Post, $"/api/v1/devices/connect/undo/{agent.Id}", null, bruno.Login.AccessToken);
        undo.StatusCode.Should().Be(HttpStatusCode.NotFound, "one account never drives another account's computer");
    }
}
