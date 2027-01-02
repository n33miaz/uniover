using System.Collections.Concurrent;
using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.RemoteIce;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

/// <summary>
/// The relay key of one channel (<c>POST /api/v1/pc/rtc/ice</c>, ADR 0060). The real adapter runs over a fake transport: no test reaches the
/// provider, and what it would send is what is checked.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed partial class RemoteIceTests(PostgresFixture postgres)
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

    private static async Task CloseAsync(TransportApp app, FakeAgent agent, Guid channel, string? token = null)
    {
        using var close = await app.App.SendAsync(HttpMethod.Post, $"/api/v1/pc/rtc/{channel}/close", null, token ?? app.Login.AccessToken);
        close.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await agent.ReceiveAsync())!.Value.GetProperty("type").GetString().Should().Be("pc.rtc.close.v1");
    }

    private static Task WaitForRevokedAsync(TransportApp app, int count) => TransportApp.WaitUntilAsync(
        async () => (await TrailAsync(app)).Count(r => r.Event == PairingEvents.PcRemoteIceRevoked) == count, "the key is cancelled");
}
