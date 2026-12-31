using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonApp;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>
/// The credential and the channel of the access before the first sign-in (ADR 0046, part 4 of the plan). Required tests 8 (the side
/// of the API) and 10.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class PrelogonChannelTests(PostgresFixture postgres)
{
    private const int PolicyViolation = 1008;
    private const int Revoked = 4403;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(false, true)]
    [InlineData(true, false)]
    public async Task TurnedOffOrWithoutAKey_EveryRouteAnswersAsUnknown(bool enabled, bool withKey)
    {
        await using var app = await StartAsync(postgres, withKey ? NewSeed() : "", enabled);
        var agent = app.Agent;
        (HttpMethod Method, string Path, string Bearer)[] routes =
        [
            (HttpMethod.Get, Url(agent.Id), app.Login.AccessToken),
            (HttpMethod.Post, Url(agent.Id, "/sessions"), app.Login.AccessToken),
            (HttpMethod.Post, Url(agent.Id, $"/sessions/{Guid.NewGuid()}/approval"), app.Login.AccessToken),
            (HttpMethod.Post, CredentialRoute, agent.Token),
            (HttpMethod.Get, $"/api/v1/devices/agents/{agent.Slug}/prelogon", agent.Token),
        ];

        foreach (var (method, path, bearer) in routes)
        {
            using var response = await app.App.SendAsync(method, path, bearer: bearer);
            // For an unknown write the page of the app answers 405: the 404 to compare with is the one of an unknown read.
            using var unknown = await app.App.SendAsync(
                HttpMethod.Get, path.Replace("prelogon", "made-up", StringComparison.Ordinal), bearer: bearer);

            response.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
            response.StatusCode.Should().Be(unknown.StatusCode, path);
            response.Content.Headers.ContentType.Should().Be(unknown.Content.Headers.ContentType, path);
        }
    }

    [Fact]
    public async Task TheCredential_ComesOnlyFromTheAgentToken_AndOpensOnlyThisChannel()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        using (var byPerson = await app.App.SendAsync(HttpMethod.Post, CredentialRoute, bearer: app.Login.AccessToken))
        {
            byPerson.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        var credential = await CredentialAsync(app);
        using var issued = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{app.Agent.Slug}/presence-token", bearer: app.Agent.Token);
        var presence = (await Pairing.DevicesApp.JsonAsync(issued)).GetProperty("token").GetString()!;

        // The other identities do not open this channel, nor does the credential of another PC.
        foreach (var bearer in new[] { null, app.Login.AccessToken, app.Agent.Token, presence, credential[..^1] + "!" })
        {
            (await HandshakeAsync(app, "prelogon", bearer)).Should().Be(HttpStatusCode.Unauthorized);
        }

        (await HandshakeAsync(app, "prelogon", credential)).Should().Be(HttpStatusCode.BadRequest, "valid, but without the upgrade");
        var other = await app.PairAnotherAsync("Outro PC");
        (await HandshakeAsync(app, "prelogon", credential, other.Slug)).Should().Be(HttpStatusCode.Forbidden);

        // And this credential opens none of the other routes of the PC.
        foreach (var route in new[] { "ws", "ws/handover", "presence", "token" })
        {
            (await HandshakeAsync(app, route, credential)).Should().Be(HttpStatusCode.Unauthorized, route);
        }

        using (var byCredential = await app.App.SendAsync(HttpMethod.Post, CredentialRoute, bearer: credential))
        {
            byCredential.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        app.App.Logs.Lines.Should().NotContain(l => l.Contains(credential, StringComparison.Ordinal));
        await using var db = app.App.Db();
        (await db.PairingAudit.CountAsync(a => a.Event == "prelogon_token_issued", Ct)).Should().Be(1);
    }

    [Fact]
    public async Task ANewCredential_TakesThePlaceOfTheOldOne_OnItsFirstUse()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        var first = await CredentialAsync(app);
        (await HandshakeAsync(app, "prelogon", first)).Should().Be(HttpStatusCode.BadRequest);

        // A refused administrator request leaves the installed component with the first one.
        var second = await CredentialAsync(app);
        second.Should().NotBe(first);
        (await HandshakeAsync(app, "prelogon", first)).Should().Be(HttpStatusCode.BadRequest);

        (await HandshakeAsync(app, "prelogon", second)).Should().Be(HttpStatusCode.BadRequest);
        (await HandshakeAsync(app, "prelogon", first)).Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task ThePc_IsAvailableOnlyWhileItsChannelSaysReady_AndOnlyForWhoPairedIt()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        (await AvailableAsync(app)).Should().BeFalse("nothing is connected");

        await using (var service = await ReadyAsync(app))
        {
            var guest = await app.App.NewGuestAsync(["module:pc"]);
            using var other = await app.App.SendAsync(HttpMethod.Get, Url(app.Agent.Id), bearer: guest.Login.AccessToken);
            using var unknown = await app.App.SendAsync(HttpMethod.Get, Url(Guid.NewGuid()), bearer: app.Login.AccessToken);
            other.StatusCode.Should().Be(HttpStatusCode.NotFound);
            unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);

            await service.SendStateAsync("closed", "signed_in");
            await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "somebody signed in");
            await service.SendStateAsync("ready");
            await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "ready again");
            app.Presence.Get(app.Agent.Slug)?.Connected.Should().NotBe(true, "this channel does not count as the agent");
        }

        await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "the channel closed");
    }

    [Theory]
    [InlineData("agent.hello.v1", """{"agentVersion":"1.0.0","capabilities":[]}""")]
    [InlineData("presence.state.v1", """{"uptimeSeconds":1,"session":"none","agent":"stopped","serviceVersion":"1.0.0"}""")]
    [InlineData("prelogon.state.v1", """{"state":"ready","serviceVersion":"1.0.0","text":"abc"}""")]
    [InlineData("prelogon.state.v1", """{"state":"ready","serviceVersion":"1.0.0"}""", "agent:outro-pc")]
    [InlineData("prelogon.proof.v1", """{"sessionId":"0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f","proof":"01"}""")]
    public async Task AnythingOutsideTheContractOfThisChannel_ClosesIt(string type, string body, string? source = null)
    {
        await using var app = await StartAsync(postgres, NewSeed());
        await using var service = await FakePrelogonService.ConnectAsync(app, await CredentialAsync(app));

        await service.SendAsync(type, JsonNode.Parse(body)!.AsObject(), source: source);

        (await service.WaitForCloseAsync()).Should().Be(PolicyViolation);
    }

    [Fact]
    public async Task RevokingThePc_ClosesTheOpenChannel_AndInvalidatesTheCredential()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        var credential = await CredentialAsync(app);
        await using var service = await FakePrelogonService.ConnectAsync(app, credential);
        await service.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "available");

        (await app.App.RevokeRawAsync(app.Login, app.Agent.Id)).Dispose();

        (await service.WaitForCloseAsync()).Should().Be(Revoked);
        (await HandshakeAsync(app, "prelogon", credential)).Should().Be(HttpStatusCode.Forbidden);
        using var again = await app.App.SendAsync(HttpMethod.Post, CredentialRoute, bearer: app.Agent.Token);
        again.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }
}
