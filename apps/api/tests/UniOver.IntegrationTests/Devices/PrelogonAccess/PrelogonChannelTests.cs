using System.Data.Common;
using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UniOver.IntegrationTests.Devices.Pairing;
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
    private const int Replaced = 4409;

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

        foreach (var (_, path, _) in routes.Where(r => r.Method == HttpMethod.Post))
        {
            foreach (var bearer in new[] { null, "not-a-token", app.Login.AccessToken, agent.Token })
            {
                using var anyone = await app.App.SendAsync(HttpMethod.Post, path, bearer: bearer);
                anyone.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
            }
        }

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
        var presence = (await DevicesApp.JsonAsync(issued)).GetProperty("token").GetString()!;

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
        var other = await app.PairAnotherAsync("Outro PC");
        var first = await CredentialAsync(app);
        await using var installed = await FakePrelogonService.ConnectAsync(app, first);
        await installed.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the first one is in use");

        // A refused administrator request leaves the installed component with the first one.
        var second = await NextCredentialAsync(app);
        second.Should().NotBe(first);
        (await HandshakeAsync(app, "prelogon", first)).Should().Be(HttpStatusCode.BadRequest);

        // Nor does an opening that opens nothing: without the upgrade, or on the route of another PC.
        (await HandshakeAsync(app, "prelogon", second)).Should().Be(HttpStatusCode.BadRequest);
        (await HandshakeAsync(app, "prelogon", second, other.Slug)).Should().Be(HttpStatusCode.Forbidden);
        (await HandshakeAsync(app, "prelogon", first)).Should().Be(HttpStatusCode.BadRequest);

        await using var renewed = await FakePrelogonService.ConnectAsync(app, second);
        (await installed.WaitForCloseAsync()).Should().Be(Replaced);
        (await HandshakeAsync(app, "prelogon", first)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "prelogon", second)).Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task TheAgentToken_DoesNotReplaceACredentialInUse()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        var installed = await CredentialAsync(app);
        await using var service = await FakePrelogonService.ConnectAsync(app, installed);
        await service.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the installed one is in use");

        // The token of the agent is all that a program of the person who uses the PC holds.
        using var again = await app.App.SendAsync(HttpMethod.Post, CredentialRoute, bearer: app.Agent.Token);

        again.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await HandshakeAsync(app, "prelogon", installed)).Should().Be(HttpStatusCode.BadRequest, "the installed one stays valid");
        (await AvailableAsync(app)).Should().BeTrue();
    }

    /// <summary>The older opening stops at one of its two reads of the credential, and the newer one arrives in between.</summary>
    [Theory]
    [InlineData(1, Revoked)]
    [InlineData(2, Replaced)]
    public async Task TheChannelOfTheNewCredential_Stays_WhenAnOlderOpeningEndsLater(int heldRead, int closedWith)
    {
        var held = new HeldCredentialRead(heldRead);
        await using var app = await StartAsync(postgres, NewSeed(), options: new DevicesAppOptions { CommandInterceptor = held });
        var first = await CredentialAsync(app);
        await using (var installed = await FakePrelogonService.ConnectAsync(app, first))
        {
            await installed.SendStateAsync("ready");
            await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the first one is in use");
        }

        await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "its channel closed");
        var second = await NextCredentialAsync(app);
        held.Arm();
        var opening = FakePrelogonService.ConnectAsync(app, first);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        await using var newer = await FakePrelogonService.ConnectAsync(app, second);
        await newer.SendStateAsync("ready");
        if (heldRead == 1)
        {
            await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the newer one is in place");
        }
        else
        {
            // The older one is already taking the place: the newer one waits for its turn.
            for (var i = 0; i < 10; i++)
            {
                (await AvailableAsync(app)).Should().BeFalse("one opening is decided at a time");
                await Task.Delay(100, Ct);
            }
        }

        held.Release();
        await using var older = await opening;

        (await older.WaitForCloseAsync()).Should().Be(closedWith);
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the newer one is in place");
        await newer.SendStateAsync("closed", "signed_in");
        await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "the newer one is still heard");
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

    [Theory]
    [InlineData("prelogon.state.v1", """{"state":"ready","serviceVersion":"1.0.0","text":"typed-text-marker"}""")]
    [InlineData("prelogon.state.v1", """{"state":"typed-text-marker","serviceVersion":"1.0.0"}""")]
    [InlineData("prelogon.typed-text-marker.v1", "{}")]
    [InlineData("prelogon.state.v1", """{"state":"ready","serviceVersion":"1.0.0"}""", "agent:typed-text-marker")]
    public async Task ARefusedFrame_IsLoggedWithoutItsText(string type, string body, string? source = null)
    {
        await using var app = await StartAsync(postgres, NewSeed());
        await using var service = await FakePrelogonService.ConnectAsync(app, await CredentialAsync(app));

        await service.SendAsync(type, JsonNode.Parse(body)!.AsObject(), source: source);

        (await service.WaitForCloseAsync()).Should().Be(PolicyViolation);
        app.App.Logs.Lines.Should().Contain(l => l.Contains("sent a refused frame", StringComparison.Ordinal));
        app.App.Logs.Lines.Should().NotContain(l => l.Contains("typed-text-marker", StringComparison.Ordinal));
    }

    [Fact]
    public async Task AMessageOverTheLimit_IsNotEvenRead()
    {
        await using var app = await StartAsync(postgres, NewSeed(), more: ("MessagesPerMinute", "1"));
        await using var service = await FakePrelogonService.ConnectAsync(app, await CredentialAsync(app));

        await service.SendStateAsync("ready");
        await service.SendAsync("prelogon.state.v1", new JsonObject { ["state"] = "not-in-the-contract" });

        (await service.WaitForCloseAsync()).Should().Be(PolicyViolation);
        app.App.Logs.Lines.Where(l => l.Contains("sent a refused frame", StringComparison.Ordinal))
            .Should().ContainSingle().Which.Should().Contain("rate_limited", "the contract would give another reason");
    }

    [Fact]
    public async Task MoreMessagesThanTheLimitOfTheChannel_CloseIt()
    {
        await using var app = await StartAsync(postgres, NewSeed(), more: ("MessagesPerMinute", "3"));
        await using var service = await FakePrelogonService.ConnectAsync(app, await CredentialAsync(app));

        foreach (var state in new[] { "ready", "connected", "ready" })
        {
            await service.SendStateAsync(state);
        }

        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "within the limit the channel stays open");
        await service.SendStateAsync("ready");

        (await service.WaitForCloseAsync()).Should().Be(PolicyViolation);

        // The count is of each channel: the next one starts with its own.
        await using var next = await ReadyAsync(app);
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

    /// <summary>Holds the result of one read of the credential, counted from <see cref="Arm"/>.</summary>
    internal sealed class HeldCredentialRead(int position) : DbCommandInterceptor
    {
        private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _armed;
        private int _reads;

        public Task Reached => _reached.Task;

        public void Arm() => Volatile.Write(ref _armed, 1);

        public void Release() => _release.TrySetResult();

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (Volatile.Read(ref _armed) == 1
                && command.CommandText.Contains("prelogon_credential_hash", StringComparison.OrdinalIgnoreCase)
                && Interlocked.Increment(ref _reads) == position)
            {
                _reached.TrySetResult();
                await _release.Task.WaitAsync(FakeAgent.Patience, cancellationToken);
            }

            return result;
        }
    }
}
