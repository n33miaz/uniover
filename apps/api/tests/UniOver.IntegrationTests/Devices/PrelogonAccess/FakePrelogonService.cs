using System.Net;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using NSec.Cryptography;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>The network component of the PC, simulated: its own credential, its own route and only the messages of the contract.</summary>
internal sealed class FakePrelogonService : IAsyncDisposable
{
    private readonly WebSocket _socket;

    internal FakePrelogonService(string slug, WebSocket socket)
    {
        Slug = slug;
        _socket = socket;
    }

    public string Slug { get; }

    public static async Task<FakePrelogonService> ConnectAsync(
        TransportApp app, string credential, string? slug = null, Action<HttpRequest>? configure = null)
    {
        slug ??= app.Agent.Slug;
        var client = app.Server.CreateWebSocketClient();
        client.ConfigureRequest = request =>
        {
            request.Headers.Authorization = $"Bearer {credential}";
            configure?.Invoke(request);
        };
        using var timeout = new CancellationTokenSource(FakeAgent.Patience);
        return new FakePrelogonService(
            slug, await client.ConnectAsync(new Uri($"wss://localhost/api/v1/devices/agents/{slug}/prelogon"), timeout.Token));
    }

    public async Task SendAsync(string type, JsonObject body, Guid? correlationId = null, string? source = null)
    {
        using var timeout = new CancellationTokenSource(FakeAgent.Patience);
        var text = FakeAgent.Envelope(type, source ?? $"agent:{Slug}", body, correlationId);
        await _socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, timeout.Token);
    }

    public Task SendStateAsync(string state, string? reason = null)
    {
        var body = new JsonObject { ["state"] = state, ["serviceVersion"] = "0.91.0" };
        if (reason is not null)
        {
            body["reason"] = reason;
        }

        return SendAsync("prelogon.state.v1", body);
    }

    public Task SendResultAsync(JsonElement answered, bool accepted, string? reason = null)
    {
        var body = new JsonObject { ["sessionId"] = SessionOf(answered), ["accepted"] = accepted };
        if (reason is not null)
        {
            body["reason"] = reason;
        }

        return SendAsync("prelogon.result.v1", body, answered.GetProperty("id").GetGuid());
    }

    public async Task AnswerAsync(JsonElement offer, string sdp, string code, string keyId, uint windowsSession = 1)
    {
        var id = offer.GetProperty("id").GetGuid();
        await SendAsync("prelogon.answer.v1", new JsonObject { ["sessionId"] = SessionOf(offer), ["sdp"] = sdp }, id);
        await SendAsync(
            "prelogon.challenge.v1",
            new JsonObject
            {
                ["sessionId"] = SessionOf(offer),
                ["windowsSession"] = windowsSession,
                ["keyIds"] = new JsonArray(keyId),
                ["code"] = code,
            },
            id);
    }

    public static string SessionOf(JsonElement message) => message.GetProperty("body").GetProperty("sessionId").GetString()!;

    /// <summary>The next message, which must be of the given type.</summary>
    public async Task<JsonElement> ReceiveAsync(string type)
    {
        var (message, status) = await ReadAsync();
        message.Should().NotBeNull($"{type} was expected, not a close ({status})");
        message!.Value.GetProperty("type").GetString().Should().Be(type);
        return message.Value;
    }

    public async Task<int> WaitForCloseAsync()
    {
        while (true)
        {
            var (message, status) = await ReadAsync();
            if (message is null)
            {
                return (int)status!;
            }
        }
    }

    private async Task<(JsonElement? Message, WebSocketCloseStatus? Status)> ReadAsync()
    {
        using var timeout = new CancellationTokenSource(FakeAgent.Patience);
        var buffer = new byte[16 * 1024];
        using var message = new MemoryStream();
        while (true)
        {
            var part = await _socket.ReceiveAsync(buffer, timeout.Token);
            if (part.MessageType == WebSocketMessageType.Close)
            {
                if (_socket.State == WebSocketState.CloseReceived)
                {
                    try
                    {
                        await _socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "ok", timeout.Token);
                    }
                    catch (IOException ex) when (ex.InnerException is ObjectDisposedException)
                    {
                        // The server did not wait for the answer; its close status was already read.
                    }
                }

                return (null, part.CloseStatus);
            }

            message.Write(buffer, 0, part.Count);
            if (part.EndOfMessage)
            {
                return (JsonSerializer.Deserialize<JsonElement>(message.ToArray()), null);
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_socket.State == WebSocketState.Open)
        {
            try
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await _socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "bye", timeout.Token);
            }
            catch (Exception ex) when (ex is WebSocketException or OperationCanceledException
                or IOException { InnerException: ObjectDisposedException })
            {
                // Already gone.
            }
        }

        _socket.Dispose();
    }
}

/// <summary>The real API with the mode turned on only for the test, and the calls the two test classes share.</summary>
internal static class PrelogonApp
{
    public const string CredentialRoute = "/api/v1/devices/agents/prelogon-credential";
    private const string Section = "Modules:Devices:";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static string Url(Guid agentId, string rest = "") => $"/api/v1/devices/agents/{agentId}/prelogon{rest}";

    public static string NewSeed() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    public static string NewCode() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));

    public static PublicKey PublicOf(string seed)
    {
        using var key = Key.Import(SignatureAlgorithm.Ed25519, Convert.FromBase64String(seed), KeyBlobFormat.RawPrivateKey);
        return key.PublicKey;
    }

    public static string IdOf(string seed) => UnlockSigningKey.IdOf(PublicOf(seed).Export(KeyBlobFormat.RawPublicKey));

    public static Task<TransportApp> StartAsync(
        PostgresFixture postgres, string seed, bool enabled = true, DevicesAppOptions? options = null, params (string Key, string Value)[] more)
    {
        var settings = new Dictionary<string, string?>
        {
            [Section + "UnlockApproval:Enabled"] = "true",
            [Section + "UnlockApproval:SigningKey"] = seed,
        };
        if (enabled)
        {
            settings[Section + "PrelogonAccess:Enabled"] = "true";
        }

        foreach (var (key, value) in more)
        {
            settings[Section + "PrelogonAccess:" + key] = value;
        }

        return TransportApp.StartAsync(postgres, (options ?? new DevicesAppOptions()) with { ExtraSettings = settings });
    }

    public static async Task<string> CredentialAsync(TransportApp app, PairedAgent? agent = null)
    {
        using var response = await app.App.SendAsync(HttpMethod.Post, CredentialRoute, bearer: (agent ?? app.Agent).Token);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (response.Headers.CacheControl?.NoStore).Should().BeTrue("the secret of the answer cannot stay in a cache");
        return (await DevicesApp.JsonAsync(response)).GetProperty("credential").GetString()!;
    }

    /// <summary>
    /// A pending credential beside the one in use. The route refuses to issue it, so the one in use is put aside while it answers; the
    /// channel still decides what to do when both exist.
    /// </summary>
    public static async Task<string> NextCredentialAsync(TransportApp app, PairedAgent? agent = null)
    {
        var id = (agent ?? app.Agent).Id;
        await using var db = app.App.Db();
        var row = db.Agents.Where(a => a.Id == id);
        var inUse = await row.Select(a => a.PrelogonCredentialHash).SingleAsync(TestContext.Current.CancellationToken);
        await row.ExecuteUpdateAsync(
            s => s.SetProperty(a => a.PrelogonCredentialHash, (byte[]?)null), TestContext.Current.CancellationToken);
        var next = await CredentialAsync(app, agent);
        await row.ExecuteUpdateAsync(
            s => s.SetProperty(a => a.PrelogonCredentialHash, inUse), TestContext.Current.CancellationToken);
        return next;
    }

    /// <summary>The network component connected and ready to receive a connection.</summary>
    public static async Task<FakePrelogonService> ReadyAsync(TransportApp app, string? bearer = null, PairedAgent? agent = null)
    {
        var service = await FakePrelogonService.ConnectAsync(app, await NextCredentialAsync(app, agent), agent?.Slug);
        await service.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app, bearer, agent), "the PC is available");
        return service;
    }

    public static async Task<bool> AvailableAsync(TransportApp app, string? bearer = null, PairedAgent? agent = null)
    {
        using var response = await app.App.SendAsync(HttpMethod.Get, Url((agent ?? app.Agent).Id), bearer: bearer ?? app.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("available").GetBoolean();
    }

    /// <summary>A plain request to a route of the agent, to see what the opening of the channel answers.</summary>
    public static async Task<HttpStatusCode> HandshakeAsync(TransportApp app, string route, string? bearer, string? slug = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/devices/agents/{slug ?? app.Agent.Slug}/{route}");
        if (bearer is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        using var response = await app.App.Client.SendAsync(request, Ct);
        return response.StatusCode;
    }

    /// <summary>The audit lines of the mode, without order: two lines may share the instant of the test clock.</summary>
    public static async Task<string[]> AuditAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.PairingAudit.Where(a => a.Event.StartsWith("pc_prelogon")).Select(a => a.Event).ToArrayAsync(Ct);
    }
}
