using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.PrelogonAccess;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteIce;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

/// <summary>
/// The relay key of one channel (<c>POST /api/v1/pc/rtc/ice</c>, ADR 0060). The real adapter runs over a fake transport: no test reaches the
/// provider, and what it would send is what is checked.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class RemoteIceTests(PostgresFixture postgres)
{
    private const string ProviderKeyId = "provider-key-zeta";
    private const string ProviderToken = "provider-token-zeta";
    private const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    private static readonly string[] Capabilities = ["transport.keepalive.v1", "pc.control.v1", "pc.rtc.v1", "pc.device.v1"];

    private static readonly string[] WithTv = [.. Capabilities, "tv.rtc.v1"];

    private static readonly string[] TvOnly = ["tv"];

    private static readonly string[] PcAndTv = ["pc", "tv"];

    private static readonly string[] WithoutApproval = ["transport.keepalive.v1", "pc.control.v1", "pc.rtc.v1"];

    private static readonly string[] OnlyPc = ["module:pc"];

    private static readonly string[] OnlyTv = ["module:tv", "tv:control"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // ---- support ----

    /// <summary>The provider: gives numbered keys and remembers what it was asked.</summary>
    private sealed class FakeProvider : HttpMessageHandler
    {
        private int _issued;

        public ConcurrentQueue<(string Path, string? Authorization, string Body)> Requests { get; } = new();

        public bool Broken { get; set; }

        /// <summary>While set, a new key is only answered when it completes.</summary>
        public TaskCompletionSource? Gate { get; set; }

        /// <summary>Runs while the provider cancels a key.</summary>
        public Func<Task>? Revoking { get; set; }

        public IEnumerable<(string Path, string? Authorization, string Body)> Issues => Requests.Where(r => r.Path.EndsWith("/generate-ice-servers", StringComparison.Ordinal));

        public IEnumerable<string> Revoked => Requests.Where(r => r.Path.EndsWith("/revoke", StringComparison.Ordinal)).Select(r => r.Path.Split('/')[^2]);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken);
            Requests.Enqueue((request.RequestUri!.AbsolutePath, request.Headers.Authorization?.ToString(), body));
            if (Broken)
            {
                return new HttpResponseMessage(HttpStatusCode.InternalServerError) { Content = new StringContent("detail-zeta") };
            }

            if (request.RequestUri.AbsolutePath.EndsWith("/revoke", StringComparison.Ordinal))
            {
                await (Revoking?.Invoke() ?? Task.CompletedTask);
                return new HttpResponseMessage(HttpStatusCode.NoContent);
            }

            var number = Interlocked.Increment(ref _issued);
            if (Gate is { } gate)
            {
                await gate.Task.WaitAsync(cancellationToken);
            }

            return new HttpResponseMessage(HttpStatusCode.Created)
            {
                Content = new StringContent(
                    $$"""
                    {"iceServers":[{"urls":["stun:stun.example.test:3478"]},
                    {"urls":["turn:turn.example.test:3478?transport=udp"],"username":"user-zeta-{{number}}","credential":"secret-zeta-{{number}}"}]}
                    """,
                    System.Text.Encoding.UTF8, "application/json"),
            };
        }
    }

    private Task<TransportApp> StartAsync(FakeProvider provider, params (string Key, string Value)[] settings) =>
        StartAsync(provider, null, settings);

    private Task<TransportApp> StartAsync(FakeProvider provider, DbCommandInterceptor? interceptor, params (string Key, string Value)[] settings)
    {
        var all = new Dictionary<string, string?> { ["Enabled"] = "true", ["AcceptEstimatedCeiling"] = "true", ["KeyId"] = ProviderKeyId, ["ApiToken"] = ProviderToken };
        foreach (var (key, value) in settings)
        {
            all[key] = value;
        }

        return TransportApp.StartAsync(postgres, new DevicesAppOptions
        {
            CommandInterceptor = interceptor,
            ExtraSettings = all.ToDictionary(s => $"Modules:Devices:RemoteIce:{s.Key}", s => s.Value),
            ConfigureServices = services =>
                services.AddHttpClient(nameof(IRemoteIceProvider)).ConfigurePrimaryHttpMessageHandler(() => provider),
        });
    }

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, string[]? capabilities = null)
    {
        var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities ?? Capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello");
        return agent;
    }

    private static Task<HttpResponseMessage> AskAsync(TransportApp app, string? token = null) =>
        app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/ice", bearer: token ?? app.Login.AccessToken);

    /// <summary>Asks for a key that has to be given, and returns the id an offer carries to use it.</summary>
    private static async Task<Guid> GrantAsync(TransportApp app)
    {
        using var response = await AskAsync(app);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("grantId").GetGuid();
    }

    private static Task<HttpResponseMessage> OfferAsync(TransportApp app, string? token = null, Guid? grant = null, string[]? scopes = null) =>
        app.App.SendAsync(
            HttpMethod.Post, "/api/v1/pc/rtc/offer", new { sdp = FakeSdp, scopes, iceGrantId = grant }, token ?? app.Login.AccessToken);

    /// <summary>The direct attempt: the agent accepts the offer. With <paramref name="replacing"/> it is also told to close the one before.</summary>
    private static async Task<Guid> OpenChannelAsync(
        TransportApp app, FakeAgent agent, string? token = null, bool replacing = false, Guid? grant = null, string[]? scopes = null)
    {
        var posting = OfferAsync(app, token, grant, scopes);
        var command = (await agent.ReceiveAsync())!.Value;
        var (id, sessionId) = (command.GetProperty("id").GetGuid(), command.GetProperty("body").GetProperty("sessionId").GetGuid());
        await agent.SendTextAsync(agent.Envelope("pc.rtc.answer.v1", new JsonObject { ["sessionId"] = sessionId, ["sdp"] = "ANSWER" }, id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));
        if (replacing)
        {
            (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
        }

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return sessionId;
    }

    /// <summary>Everything a key asks for: the direct attempt and the passkey of just now.</summary>
    private static async Task<Guid> PrepareAsync(TransportApp app, FakeAgent agent)
    {
        var channel = await OpenChannelAsync(app, agent);
        await ConfirmAsync(app);
        return channel;
    }

    private static async Task ConfirmAsync(TransportApp app)
    {
        using var authenticator = new VirtualAuthenticator();
        await app.App.RegisterPasskeyAsync(app.Login, authenticator);
        await app.App.ConfirmStepUpAsync(app.Login, authenticator, RemoteIceHandler.StepUpAction);
    }

    private static async Task ShouldRefuseAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        response.StatusCode.Should().Be(status);
        (await DevicesApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith(type);
    }

    private static async Task<List<PairingAuditEntry>> TrailAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.AsNoTracking().Where(a => a.Event.StartsWith("pc_remote_ice")).OrderBy(a => a.Id).ToListAsync(Ct);
    }

    /// <summary>Keys issued before, as the trail remembers them.</summary>
    private static async Task SeedIssuedAsync(TransportApp app, int count, TimeSpan ago, Guid? userId = null)
    {
        await using var db = app.App.Db();
        for (var i = 0; i < count; i++)
        {
            db.PairingAudit.Add(PairingAuditEntry.Create(
                PairingEvents.PcRemoteIceIssued, Guid.NewGuid(), Guid.NewGuid(), userId ?? Guid.NewGuid(), null, null, app.App.Time.GetUtcNow() - ago));
        }

        await db.SaveChangesAsync(Ct);
    }

    private static async Task<Guid> OwnerIdAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.Where(a => a.Event == PairingEvents.PcDirectOpened).Select(a => a.UserId!.Value).FirstAsync(Ct);
    }

    // ---- off ----

    [Fact]
    public async Task WithoutAProviderKey_TheListIsEmpty_AndNothingIsAskedOrWritten()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("ApiToken", ""));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("iceServers").GetArrayLength().Should().Be(0);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task WithTheSwitchOff_TheKeyIsRefusedAndAudited_AndTheDirectChannelStillOpens()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Enabled", "false"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.ServiceUnavailable, "remote-ice-off");
        await OpenChannelAsync(app, agent, replacing: true);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_switched_off");
    }

    [Fact]
    public async Task WithTheSwitchOnButTheEstimateNotAccepted_NoKeyIsIssued_AndTheStartSaysWhy()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("AcceptEstimatedCeiling", "false"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.ServiceUnavailable, "remote-ice-off");
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_switched_off");
        app.App.Logs.Lines.Should().ContainSingle(l => l.Contains("AcceptEstimatedCeiling", StringComparison.Ordinal))
            .Which.Should().NotContain(ProviderKeyId).And.NotContain(ProviderToken);
    }

    [Theory]
    [InlineData("ApiToken", "malformed-zeta\n")]
    [InlineData("ApiToken", "malformed-zeta-\u00e3")]
    [InlineData("KeyId", "malformed-zeta\n")]
    [InlineData("KeyId", "malformed-zeta-\u00e3")]
    public async Task AMalformedProviderKey_LeavesTheFeatureOff_AndNeverReachesTheLogs(string option, string value)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, (option, value));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("iceServers").GetArrayLength().Should().Be(0);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Should().BeEmpty();
        app.App.Logs.Lines.Should().ContainSingle(l => l.Contains($"RemoteIce:{option} ", StringComparison.Ordinal));
        (string.Join('\n', app.App.Logs.Lines) + string.Join('\n', app.App.Logs.Scopes)).Should().NotContain("malformed-zeta");
    }

    // ---- who may ----

    [Theory]
    [InlineData("Enabled", "true")]
    [InlineData("Enabled", "false")]
    [InlineData("ApiToken", "")]
    public async Task AGuestWithOnlyTheTv_GetsTheSameRefusal_WithTheFeatureOnOrOff(string option, string value)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, (option, value));
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Bruno", OnlyTv);

        using var response = await AskAsync(app, guest.Login.AccessToken);

        await ShouldRefuseAsync(response, HttpStatusCode.Forbidden, PcProblems.DirectForbiddenType);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_refused");
    }

    [Fact]
    public async Task TheKeyWaitsForTheApprovedDevice_AndThenForThePasskey()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        using (var anonymous = await app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/ice"))
        {
            anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        await using var agent = await ConnectAsync(app);
        using (var early = await AskAsync(app))
        {
            await ShouldRefuseAsync(early, HttpStatusCode.Conflict, "remote-ice-direct-first");
        }

        await OpenChannelAsync(app, agent);
        using (var withoutPasskey = await AskAsync(app))
        {
            withoutPasskey.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await withoutPasskey.Content.ReadAsStringAsync(Ct)).Should().Contain(RemoteIceHandler.StepUpAction);
        }

        provider.Requests.Should().BeEmpty("nothing is asked of the provider before every check");
        await ConfirmAsync(app);
        using var issued = await AskAsync(app);
        issued.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_refused", "pc_remote_ice_refused", "pc_remote_ice_issued");
    }

    [Theory]
    [InlineData("denied")]
    [InlineData("pending")]
    public async Task ADeviceThePcRefusesInAnOffer_LosesTheProof(string state)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var posting = app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/offer", new { sdp = FakeSdp }, app.Login.AccessToken);
        var offer = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1",
            new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = $"device_{state}", ["message"] = "no" } },
            offer.GetProperty("id").GetGuid()));
        using (var refusedOffer = await posting.WaitAsync(FakeAgent.Patience, Ct))
        {
            refusedOffer.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-direct-first");
        provider.Requests.Should().BeEmpty();
    }

    [Theory]
    [InlineData("denied")]
    [InlineData("pending")]
    public async Task ADeviceThePcStopsApproving_LosesTheProof_AndItDoesNotComeBackByItself(string state)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var device = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).GetClaim("sid").Value).ToString("N");
        await agent.SendTextAsync(agent.Envelope(
            "pc.device.state.v1", new JsonObject { ["deviceId"] = device, ["state"] = state, ["at"] = "2026-12-30T14:00:00Z" }));
        var states = app.App.Services.GetRequiredService<PcDeviceStates>();
        await TransportApp.WaitUntilAsync(() => states.RefusalFor(app.Agent.Slug, device) is not null, "the notice of the PC");

        using (var refused = await AskAsync(app))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        app.App.Time.Advance(PcDeviceStates.Validity);
        using var later = await AskAsync(app);

        await ShouldRefuseAsync(later, HttpStatusCode.Conflict, "remote-ice-direct-first");
        provider.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task AnAgentThatDoesNotAskForTheApproval_ProvesNothing()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app, WithoutApproval);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-direct-first");
        provider.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task AnotherLoginAndAGuest_DoNotUseTheApprovalOfTheFirst()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var another = await app.App.LoginAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Bruno", OnlyPc);

        using var otherLogin = await AskAsync(app, another.AccessToken);
        using var otherAccount = await AskAsync(app, guest.Login.AccessToken);

        await ShouldRefuseAsync(otherLogin, HttpStatusCode.Conflict, "remote-ice-direct-first");
        otherAccount.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        provider.Requests.Should().BeEmpty();
    }

    // ---- the key ----

    [Fact]
    public async Task TheKeyIsShort_NeverStored_AndNeitherItNorTheProviderKeyAreInTheTrailOrTheLogs()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var text = await response.Content.ReadAsStringAsync(Ct);
        text.Should().NotContain("null").And.NotContain(ProviderKeyId).And.NotContain(ProviderToken);
        var answer = JsonDocument.Parse(text).RootElement;
        var relay = answer.GetProperty("iceServers")[1];
        (relay.GetProperty("username").GetString(), relay.GetProperty("credential").GetString()).Should().Be(("user-zeta-1", "secret-zeta-1"));
        answer.GetProperty("expiresInSeconds").GetInt32().Should().BeInRange(90, 930);

        var asked = provider.Issues.Should().ContainSingle().Subject;
        asked.Path.Should().Be($"/v1/turn/keys/{ProviderKeyId}/credentials/generate-ice-servers");
        asked.Authorization.Should().Be($"Bearer {ProviderToken}");
        var issued = (await TrailAsync(app)).Should().ContainSingle().Subject;
        issued.AgentId.Should().Be(app.Agent.Id);
        var sent = JsonDocument.Parse(asked.Body).RootElement;
        sent.GetProperty("ttl").GetInt32().Should().Be(answer.GetProperty("expiresInSeconds").GetInt32());
        sent.GetProperty("customIdentifier").GetString().Should().Be(issued.PairingId!.Value.ToString("N"), "only the id of the line of the trail");

        // The channel of the offer that names the key ends it: the address of the cancellation carries the user name.
        var channel = await OpenChannelAsync(app, agent, replacing: true, grant: answer.GetProperty("grantId").GetGuid());
        await CloseAsync(app, agent, channel);
        await WaitForRevokedAsync(app, 1);

        var written = JsonSerializer.Serialize(await TrailAsync(app)) + string.Join('\n', app.App.Logs.Lines) + string.Join('\n', app.App.Logs.Scopes);
        written.Should().NotContain("user-zeta").And.NotContain("secret-zeta").And.NotContain(ProviderKeyId).And.NotContain(ProviderToken)
            .And.NotContain("fingerprint:sha-256");
    }

    [Fact]
    public async Task ATvChannelOpenedInBetween_TakesNoKey_AndClosingItCancelsNone()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app, WithTv);
        await PrepareAsync(app, agent);
        var first = await GrantAsync(app);

        var tv = await OpenChannelAsync(app, agent, replacing: true, scopes: TvOnly);
        await CloseAsync(app, agent, tv);

        // Were the key lost to the TV, this offer would be refused.
        await CloseAsync(app, agent, await OpenChannelAsync(app, agent, grant: first));
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Fact]
    public async Task AnOfferWithoutTheId_TakesNoKey_AndEachChannelEndsTheOneItNamed()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var first = await GrantAsync(app);

        // An offer without the id, of the same login and PC, takes no key.
        await CloseAsync(app, agent, await OpenChannelAsync(app, agent, replacing: true));
        await OpenChannelAsync(app, agent, grant: first);
        await OpenChannelAsync(app, agent, replacing: true, grant: await GrantAsync(app));
        await WaitForRevokedAsync(app, 1);

        provider.Revoked.Should().Equal("user-zeta-1");
        var trail = await TrailAsync(app);
        trail.Single(r => r.Event == PairingEvents.PcRemoteIceRevoked).PairingId.Should().Be(first);
    }

    [Fact]
    public async Task AnIdThatCannotBeUsed_GetsTheSameAnswerWhateverTheReason_AndTheOfferNeverLeaves()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var another = await app.App.LoginAsync();
        var used = await GrantAsync(app);
        var channel = await OpenChannelAsync(app, agent, replacing: true, grant: used);
        var waiting = await GrantAsync(app);

        var answers = new List<string>();
        foreach (var (token, grant) in new[] { (null, used), (null, Guid.NewGuid()), (another.AccessToken, waiting) })
        {
            using var refused = await OfferAsync(app, token, grant);
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
            var problem = await DevicesApp.JsonAsync(refused);
            answers.Add($"{problem.GetProperty("type")} {problem.GetProperty("title")} {problem.TryGetProperty("detail", out _)}");
        }

        answers.Distinct().Should().ContainSingle().Which.Should().Contain("remote-ice-grant");

        // The next message to the agent is the close: no refused offer reached it, and the open channel was not replaced.
        await CloseAsync(app, agent, channel);
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Fact]
    public async Task WhenThePcRefusesTheDevice_TheTvGoesOnWithoutTheKey()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app, WithTv);
        await CloseAsync(app, agent, await PrepareAsync(app, agent));
        var posting = OfferAsync(app, grant: await GrantAsync(app), scopes: PcAndTv);
        var refused = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1",
            new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "device_denied", ["message"] = "no" } },
            refused.GetProperty("id").GetGuid()));
        var retried = (await agent.ReceiveAsync())!.Value;
        var (id, sessionId) = (retried.GetProperty("id").GetGuid(), retried.GetProperty("body").GetProperty("sessionId").GetGuid());
        await agent.SendTextAsync(agent.Envelope("pc.rtc.answer.v1", new JsonObject { ["sessionId"] = sessionId, ["sdp"] = "ANSWER" }, id));
        await agent.SendTextAsync(agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));

        using var response = await posting.WaitAsync(FakeAgent.Patience, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal(TvOnly);
        await WaitForRevokedAsync(app, 1);
    }

    [Fact]
    public async Task AnOfferWithoutThePc_CannotNameAKey()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);

        using var response = await OfferAsync(app, grant: Guid.NewGuid(), scopes: TvOnly);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync(Ct)).Should().Contain("iceGrantId");
    }

    [Fact]
    public async Task WhenTheProviderFails_TheAnswerSaysSo_AndThePlaceStaysTaken()
    {
        using var provider = new FakeProvider { Broken = true };
        await using var app = await StartAsync(provider, ("PerAccountPerDay", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var failed = await AskAsync(app);
        provider.Broken = false;
        using var again = await AskAsync(app);

        await ShouldRefuseAsync(failed, HttpStatusCode.BadGateway, "remote-ice-failed");
        (await failed.Content.ReadAsStringAsync(Ct)).Should().NotContain("detail-zeta");
        await ShouldRefuseAsync(again, HttpStatusCode.TooManyRequests, "remote-ice-quota");
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal(
            "pc_remote_ice_issued", "pc_remote_ice_failed", "pc_remote_ice_quota_stopped");
    }

    // ---- keys no offer claimed ----

    [Fact]
    public async Task AskingAgain_CancelsTheKeyNoOfferClaimed_AndFreesItsPlace()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Concurrent", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var first = await GrantAsync(app);

        var second = await GrantAsync(app);

        provider.Revoked.Should().Equal("user-zeta-1");
        (await TrailAsync(app)).Where(r => r.Event == PairingEvents.PcRemoteIceRevoked).Should().ContainSingle()
            .Which.PairingId.Should().Be(first);
        using var cancelled = await OfferAsync(app, grant: first);
        await ShouldRefuseAsync(cancelled, HttpStatusCode.Conflict, "remote-ice-grant");
        await OpenChannelAsync(app, agent, replacing: true, grant: second);
    }

    [Theory]
    [InlineData(UserAccessChangeKind.SessionEnded, null)]
    [InlineData(UserAccessChangeKind.SessionsEnded, null)]
    [InlineData(UserAccessChangeKind.AccountDisabled, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    public async Task WhenTheSessionOrThePermissionEnds_TheKeyNoOfferClaimedIsCancelled(UserAccessChangeKind kind, string? module)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await GrantAsync(app);

        await ChangeAccessAsync(app, kind, module);

        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Fact]
    public async Task ARequestAbandonedWhileTheProviderAnswers_StillKeepsTheKey_ToCancelIt()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var gate = provider.Gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var abandon = new CancellationTokenSource();
        var asking = app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/ice", bearer: app.Login.AccessToken, abandon: abandon.Token);
        await TransportApp.WaitUntilAsync(() => provider.Issues.Any(), "the provider is asked");

        await abandon.CancelAsync();
        provider.Gate = null;
        gate.SetResult();
        await FluentActions.Awaiting(() => asking).Should().ThrowAsync<OperationCanceledException>();

        // The key is held only after the provider answers: ask until the new request finds it.
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await GrantAsync(app);
                return provider.Revoked.Contains("user-zeta-1");
            },
            "the abandoned key is cancelled");
    }

    [Fact]
    public async Task ASessionThatEndsWhileTheProviderAnswers_GetsNoKey_AndItIsCancelled()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var gate = provider.Gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var asking = AskAsync(app);
        await TransportApp.WaitUntilAsync(() => provider.Issues.Any(), "the provider is asked");

        await ChangeAccessAsync(app, UserAccessChangeKind.SessionEnded);
        gate.SetResult();

        using var response = await asking;
        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-grant");
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Theory]
    [InlineData(UserAccessChangeKind.SessionEnded, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    public async Task AnAccessThatEndsDuringTheReservation_GetsNoKey_AndItIsCancelled(UserAccessChangeKind kind, string? module)
    {
        using var provider = new FakeProvider();
        var held = new PrelogonApprovalTests.HeldCommand(PairingEvents.PcRemoteIceIssued);
        await using var app = await StartAsync(provider, held);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        held.Arm();
        var asking = AskAsync(app);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        await ChangeAccessAsync(app, kind, module);
        held.Release();

        using var response = await asking.WaitAsync(FakeAgent.Patience, Ct);
        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-grant");
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    /// <summary>After the checks, but with no key held yet for the notice to find: only the database still tells it.</summary>
    [Fact]
    public async Task ASessionThatEndsRightBeforeTheReservation_ReservesNothing_AndTheProviderIsNotAsked()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await GrantAsync(app);
        provider.Revoking = async () =>
        {
            await using var identity = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
            await identity.RefreshTokens.ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, app.App.Time.GetUtcNow()), Ct);
            await ChangeAccessAsync(app, UserAccessChangeKind.SessionEnded);
        };

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.Forbidden, PcProblems.DirectForbiddenType);
        provider.Issues.Should().ContainSingle("only the first key was asked for");
        (await TrailAsync(app)).Select(r => r.Event).Should().BeEquivalentTo(
            "pc_remote_ice_issued", "pc_remote_ice_revoked", "pc_remote_ice_refused");
    }

    /// <summary>Tells the listeners, as Identity does, that the access of the account that asked changed.</summary>
    private static async Task ChangeAccessAsync(TransportApp app, UserAccessChangeKind kind, string? module = null)
    {
        var claims = new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken);
        var session = kind == UserAccessChangeKind.SessionEnded ? Guid.Parse(claims.GetClaim("sid").Value) : (Guid?)null;
        using var scope = app.App.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<UserAccessNotifier>()
            .NotifyAsync(new UserAccessChange(Guid.Parse(claims.Subject), kind, session, module));
    }

    // ---- limits ----

    [Theory]
    [InlineData(23, HttpStatusCode.TooManyRequests)]
    [InlineData(25, HttpStatusCode.OK)]
    public async Task TheAccountHasALimitInADay(int hoursAgo, HttpStatusCode expected)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("PerAccountPerDay", "2"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await SeedIssuedAsync(app, 2, TimeSpan.FromHours(hoursAgo), await OwnerIdAsync(app));

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(expected);
        provider.Issues.Count().Should().Be(expected == HttpStatusCode.OK ? 1 : 0);
    }

    [Theory]
    [InlineData(930, HttpStatusCode.OK)]
    [InlineData(929, HttpStatusCode.TooManyRequests)]
    public async Task KeysAliveHaveALimit_AndAnExpiredOneFreesItsPlace(int secondsAgo, HttpStatusCode expected)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Concurrent", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await SeedIssuedAsync(app, 1, TimeSpan.FromSeconds(secondsAgo), await OwnerIdAsync(app));

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(expected);
    }

    [Fact]
    public async Task ACancelledKeyFreesItsPlace()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Concurrent", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var channel = await OpenChannelAsync(app, agent, replacing: true, grant: await GrantAsync(app));
        using (var full = await AskAsync(app))
        {
            await ShouldRefuseAsync(full, HttpStatusCode.TooManyRequests, "remote-ice-quota");
        }

        await CloseAsync(app, agent, channel);
        await WaitForRevokedAsync(app, 1);

        using var next = await AskAsync(app);
        next.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Theory]
    [InlineData("36", 30, HttpStatusCode.OK)]
    [InlineData("35", 30, HttpStatusCode.TooManyRequests)]
    [InlineData("35", 31, HttpStatusCode.OK)]
    [InlineData("0", 31, HttpStatusCode.TooManyRequests)]
    public async Task TheCeilingCountsTheKeysOfEveryAccount_ForThirtyOneDays(string gigabytes, int daysAgo, HttpStatusCode expected)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("MonthlyGigabytes", gigabytes));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await SeedIssuedAsync(app, 2, TimeSpan.FromDays(daysAgo));

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(expected);
        provider.Issues.Count().Should().Be(expected == HttpStatusCode.OK ? 1 : 0);
    }

    [Fact]
    public async Task RequestsAtTheSameTime_NeverShareTheLastPlace()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("MonthlyGigabytes", "12"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        var responses = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => AskAsync(app)));

        responses.Count(r => r.StatusCode == HttpStatusCode.OK).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.TooManyRequests).Should().Be(5);
        provider.Issues.Should().ContainSingle();
        foreach (var response in responses)
        {
            response.Dispose();
        }
    }

    private static async Task CloseAsync(TransportApp app, FakeAgent agent, Guid channel, string? token = null)
    {
        using var close = await app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{channel}/close", null, token ?? app.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
    }

    private static Task WaitForRevokedAsync(TransportApp app, int count) => TransportApp.WaitUntilAsync(
        async () => (await TrailAsync(app)).Count(r => r.Event == PairingEvents.PcRemoteIceRevoked) == count, "the key is cancelled");
}
