using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Options;

namespace UniOver.Modules.Devices.Features.RemoteIce;

/// <summary>One entry of the list the browser gives to <c>RTCPeerConnection</c>. A server without a key leaves the two fields out.</summary>
internal sealed record RemoteIceServer(
    IReadOnlyList<string> Urls,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Username = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Credential = null)
{
    /// <summary>Never the key: a record writes all its fields.</summary>
    public override string ToString() => nameof(RemoteIceServer);
}

/// <summary>Who issues and cancels the relay keys. A failure is a value, never an exception: the message could carry the address or the key.</summary>
internal interface IRemoteIceProvider
{
    /// <summary>The servers, with exactly one relay key among them; null when the provider did not give one.</summary>
    Task<IReadOnlyList<RemoteIceServer>?> IssueAsync(Guid grantId, TimeSpan validity, CancellationToken cancellationToken);

    Task<bool> RevokeAsync(string username, CancellationToken cancellationToken);
}

/// <summary>Cloudflare Realtime TURN. The client is registered without loggers: the address of the cancellation carries half of the key.</summary>
internal sealed class CloudflareIceProvider(HttpClient http, IOptionsMonitor<DevicesModuleOptions> options) : IRemoteIceProvider
{
    public static void Configure(HttpClient client)
    {
        client.BaseAddress = new Uri("https://rtc.live.cloudflare.com/v1/turn/keys/");
        client.Timeout = TimeSpan.FromSeconds(5);
        client.MaxResponseContentBufferSize = 64 * 1024;
    }

    public async Task<IReadOnlyList<RemoteIceServer>?> IssueAsync(Guid grantId, TimeSpan validity, CancellationToken cancellationToken)
    {
        // The identifier only groups the usage at the provider: it is the id of the audit line, never of the person or the PC.
        var body = new { ttl = (int)validity.TotalSeconds, customIdentifier = grantId.ToString("N") };
        var issued = await SendAsync(
            "generate-ice-servers", JsonContent.Create(body),
            response => response.Content.ReadFromJsonAsync<Issued>(cancellationToken), cancellationToken);
        var servers = issued?.IceServers;
        return servers is not null
            && servers.All(s => s is { Urls.Count: > 0 })
            && servers.Count(s => !string.IsNullOrEmpty(s.Username) && !string.IsNullOrEmpty(s.Credential)) == 1
                ? servers
                : null;
    }

    public async Task<bool> RevokeAsync(string username, CancellationToken cancellationToken) =>
        await SendAsync($"{Uri.EscapeDataString(username)}/revoke", null, _ => Task.FromResult<object?>(true), cancellationToken) is true;

    private async Task<T?> SendAsync<T>(
        string path, HttpContent? content, Func<HttpResponseMessage, Task<T?>> read, CancellationToken cancellationToken)
    {
        try
        {
            var settings = options.CurrentValue.RemoteIce;
            if (!settings.HasKey)
            {
                return default;
            }

            using var request = new HttpRequestMessage(HttpMethod.Post, $"{Uri.EscapeDataString(settings.KeyId)}/credentials/{path}") { Content = content };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.ApiToken);
            using var response = await http.SendAsync(request, cancellationToken);
            return response.IsSuccessStatusCode ? await read(response) : default;
        }
#pragma warning disable CA1031 // Whatever failed, the message could carry the address or the key: only the cancellation of the caller goes on.
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
#pragma warning restore CA1031
        {
            return default;
        }
    }

    private sealed record Issued(IReadOnlyList<RemoteIceServer>? IceServers);
}
