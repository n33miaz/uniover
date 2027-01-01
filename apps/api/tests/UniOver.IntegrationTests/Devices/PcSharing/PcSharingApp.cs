using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

/// <summary>A common account with a PC of its own, connected.</summary>
internal sealed record PcOwner(GuestSession Session, PairedAgent Pc, FakeAgent Agent) : IAsyncDisposable
{
    public string Bearer => Session.Login.AccessToken;

    public ValueTask DisposeAsync() => Agent.DisposeAsync();
}

/// <summary>Shortcuts of the tests about a PC shared by link: two accounts, the links between them and the simulated agent.</summary>
internal static class PcSharingApp
{
    public const string Prefix = "/api/v1/pc";
    public const string AcceptUrl = $"{Prefix}/share-links/accept";
    public const string FakeSdp =
        "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 AA:BB\r\n";

    public static readonly string[] Permissions = ["module:pc", "pc:screen", "pc:files"];

    public static readonly string[] Capabilities =
    [
        "transport.keepalive.v1", "pc.control.v1", "pc.rtc.v1", "tv.rtc.v1", "pc.rtc.reconcile.v1", "pc.device.v1", "pc.screen.v1",
        "pc.files.v1", "pc.key.v2", "pc.power.v2", "pc.power.cancel.v1", "pc.power.schedule.v1", "pc.power.lid.v1", "pc.clipboard.v1",
    ];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static Task<TransportApp> StartAsync(
        PostgresFixture postgres, Dictionary<string, string?>? settings = null, DateTimeOffset? start = null) =>
        TransportApp.StartAsync(postgres, new DevicesAppOptions { PcScreen = true, ExtraSettings = settings, Start = start });

    public static async Task<PcOwner> OwnerAsync(this TransportApp app, string label, params string[] capabilities)
    {
        return await app.ConnectOwnAsync(await app.App.NewGuestAsync(Permissions, label), label, createTv: false, capabilities);
    }

    /// <summary>The account connects a computer of its own, with a TV when asked for.</summary>
    public static async Task<PcOwner> ConnectOwnAsync(
        this TransportApp app, GuestSession session, string label, bool createTv, params string[] capabilities)
    {
        await app.App.ConfirmWithPasswordAsync(session);
        var started = await app.App.StartAsync($"PC de {label}");
        using var approved = await app.App.ApproveOwnRawAsync(session.Login, new { userCode = started.UserCode, createTv });
        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        var id = (await DevicesApp.JsonAsync(approved)).GetProperty("id").GetGuid();
        using var poll = await app.App.PollRawAsync(started.PairingId, started.DeviceCode);
        var credentials = await DevicesApp.JsonAsync(poll);
        var pc = new PairedAgent(id, credentials.GetProperty("agentId").GetString()!, credentials.GetProperty("deviceToken").GetString()!);
        return new PcOwner(session, pc, await app.ConnectAsync(pc, capabilities));
    }

    public static async Task<FakeAgent> ConnectAsync(this TransportApp app, PairedAgent pc, params string[] capabilities)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, pc.Slug, pc.Token);
        await agent.SendHelloAsync("0.1.0+3f2a9c1d4e5b", capabilities.Length == 0 ? Capabilities : capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug) is { Connected: true, AgentVersion: not null }, $"hello de {pc.Slug}");
        return agent;
    }

    public static Task<GuestSession> PersonAsync(this TransportApp app, string label, params string[] permissions) =>
        app.App.NewGuestAsync(permissions.Length == 0 ? Permissions : permissions, label);

    public static string PcUrl(Guid pc, string rest) => $"{Prefix}/pcs/{pc}/{rest}";

    public static async Task<HttpResponseMessage> SendAsync(this TransportApp app, HttpMethod method, string url, string bearer, object? body = null) =>
        await app.App.SendAsync(method, url, body, bearer).WaitAsync(FakeAgent.Patience, Ct);

    public static Task<HttpResponseMessage> CreateLinkRawAsync(this TransportApp app, string bearer, Guid pc, params string[] scopes) =>
        app.SendAsync(HttpMethod.Post, PcUrl(pc, "share-links"), bearer, Scopes(scopes));

    public static async Task<(Guid Id, string Secret)> CreateLinkAsync(this TransportApp app, PcOwner owner, params string[] scopes)
    {
        using var response = await app.CreateLinkRawAsync(owner.Bearer, owner.Pc.Id, scopes);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (response.Headers.CacheControl?.NoStore).Should().BeTrue();
        var body = await DevicesApp.JsonAsync(response);
        return (body.GetProperty("id").GetGuid(), body.GetProperty("secret").GetString()!);
    }

    public static Task<HttpResponseMessage> AcceptAsync(this TransportApp app, string bearer, string? secret) =>
        app.SendAsync(HttpMethod.Post, AcceptUrl, bearer, new { secret });

    /// <summary>The PC of <paramref name="owner"/> is shared with <paramref name="bearer"/>, by a link created and accepted now.</summary>
    public static async Task ShareAsync(this TransportApp app, PcOwner owner, string bearer, params string[] scopes)
    {
        var (_, secret) = await app.CreateLinkAsync(owner, scopes);
        using var accepted = await app.AcceptAsync(bearer, secret);
        accepted.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    public static async Task<JsonElement> StatusAsync(this TransportApp app, string bearer, Guid? pc = null)
    {
        using var response = await app.SendAsync(HttpMethod.Get, $"{Prefix}/status{(pc is { } id ? $"?pcId={id}" : "")}", bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await DevicesApp.JsonAsync(response);
    }

    public static async Task<List<JsonElement>> ItemsAsync(this TransportApp app, string bearer, Guid pc, string rest)
    {
        using var response = await app.SendAsync(HttpMethod.Get, PcUrl(pc, rest), bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK, rest);
        return [.. (await DevicesApp.JsonAsync(response)).GetProperty("items").EnumerateArray()];
    }

    public static async Task<JsonElement> NextAsync(this FakeAgent agent) =>
        (await agent.ReceiveAsync().WaitAsync(FakeAgent.Patience, Ct))!.Value;

    /// <summary>The agent receives the next command and answers that it worked (an offer also gets its SDP).</summary>
    public static async Task<JsonElement> AnswerAsync(this FakeAgent agent, string? failure = null)
    {
        var command = await agent.NextAsync();
        var id = command.GetProperty("id").GetGuid();
        if (command.GetProperty("type").GetString() == "pc.rtc.offer.v1")
        {
            await agent.SendTextAsync(agent.Envelope(
                "pc.rtc.answer.v1",
                new JsonObject { ["sessionId"] = command.GetProperty("body").GetProperty("sessionId").GetGuid(), ["sdp"] = "ANSWER-SDP" },
                id));
        }

        var result = failure is null
            ? new JsonObject { ["ok"] = true }
            : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = failure, ["message"] = "recusado" } };
        await agent.SendTextAsync(agent.Envelope("command.result.v1", result, id));
        return command;
    }

    /// <summary>Sends a command that has to reach this agent, answers it and returns what arrived and what the app got.</summary>
    public static async Task<(JsonElement Command, HttpStatusCode Status, JsonElement? Body)> RunAsync(
        this TransportApp app, FakeAgent agent, string path, object? body, string bearer, Guid? pc = null)
    {
        var sending = app.App.SendAsync(HttpMethod.Post, $"{Prefix}/{path}{(pc is { } id ? $"?pcId={id}" : "")}", body, bearer);
        var command = await agent.AnswerAsync();
        using var response = await sending.WaitAsync(FakeAgent.Patience, Ct);
        return (command, response.StatusCode,
            response.StatusCode == HttpStatusCode.OK ? await DevicesApp.JsonAsync(response) : null);
    }

    /// <summary>Whatever had reached this agent would come before the key its owner presses now.</summary>
    public static async Task NothingReachedAsync(this TransportApp app, PcOwner owner)
    {
        var (command, status, _) = await app.RunAsync(owner.Agent, "key", new { key = "TAB" }, owner.Bearer, owner.Pc.Id);
        command.GetProperty("type").GetString().Should().Be("pc.key.v1");
        command.GetProperty("body").GetProperty("key").GetString().Should().Be("TAB");
        status.Should().Be(HttpStatusCode.NoContent);
    }

    /// <summary>Opens a direct channel (the control one or, with a parent, the screen) and returns its session and ticket.</summary>
    public static async Task<(Guid Session, string? Ticket)> OpenChannelAsync(
        this TransportApp app, PcOwner owner, string bearer, Guid? parent = null)
    {
        object body = parent is { } id
            ? AttachedOffer("screen", id)
            : new { sdp = FakeSdp };
        var (offer, status, _) = await app.RunAsync(owner.Agent, "rtc/offer", body, bearer, owner.Pc.Id);
        status.Should().Be(HttpStatusCode.OK);
        var sent = offer.GetProperty("body");
        return (sent.GetProperty("sessionId").GetGuid(), sent.TryGetProperty("ticket", out var ticket) ? ticket.GetString() : null);
    }

    public static async Task<JsonElement> ShouldBeProblemAsync(this HttpResponseMessage response, HttpStatusCode status, string type, string? why = null)
    {
        response.StatusCode.Should().Be(status, why);
        var problem = await DevicesApp.JsonAsync(response);
        problem.GetProperty("type").GetString().Should().EndWith("/" + type, why);
        return problem;
    }

    /// <summary>The body of the routes that receive the scopes.</summary>
    public static object Scopes(params string[] scopes) => new { scopes };

    /// <summary>The offer of a channel tied to the control one.</summary>
    public static object AttachedOffer(string scope, Guid parent) => new { sdp = FakeSdp, scopes = new[] { scope }, parentSessionId = parent };

    public static string[] Texts(this JsonElement item, string name) => [.. item.GetProperty(name).EnumerateArray().Select(v => v.GetString()!)];
}
