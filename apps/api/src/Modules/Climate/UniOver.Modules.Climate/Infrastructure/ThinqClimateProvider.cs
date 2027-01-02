using System.Buffers.Text;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>
/// A nuvem oficial (ThinQ Connect), com as mesmas chamadas de <c>thinq_api.py</c> do SDK do fabricante. O endereço é fixo e
/// https; o log leva só o código de erro, nunca o token, o caminho ou a mensagem de lá.
/// </summary>
internal sealed partial class ThinqClimateProvider(
    HttpClient http, IOptions<ClimateModuleOptions> options, ILogger<ThinqClimateProvider> logger) : IClimateProvider
{
    /// <summary>O nome do cliente no <c>HttpClientFactory</c> (os testes trocam só o manipulador dele).</summary>
    public const string Name = "climate-maker";

    /// <summary>
    /// The <c>x-api-key</c> that the public SDK of the maker ships to everybody, in
    /// https://github.com/thinq-connect/pythinqconnect/blob/bfeb37f75ae001c231dbcde771e4152b30f82346/thinqconnect/const.py (<c>API_KEY</c>).
    /// Every client of the SDK sends the same one: it is not a secret of UniOver nor of a person, and a secret scanner that points to it
    /// found a public value. What identifies a person is the token.
    /// </summary>
    private const string PublicApiKey = "v6GFvkweNo7DK7yD3ylIZ9w52aKBU0eJ7wLXkSR3";

    private const string List = "devices";
    private const int MaxResponseBytes = 1024 * 1024;

    [LoggerMessage(Level = LogLevel.Warning, Message = "A nuvem do ar-condicionado recusou a chamada ({Status}, código {Code}).")]
    private static partial void LogRefused(ILogger logger, ClimateStatus status, int code);

    [LoggerMessage(Level = LogLevel.Warning, Message = "A nuvem do ar-condicionado não respondeu ({ErrorType}).")]
    private static partial void LogUnreachable(ILogger logger, string errorType);

    public static void Configure(HttpClient client)
    {
        client.Timeout = TimeSpan.FromSeconds(15);
        client.MaxResponseContentBufferSize = MaxResponseBytes;
    }

    public bool CanServe(string country) => ThinqRegions.Of(country) is not null;

    public async Task<ClimateFetch<IReadOnlyList<ListedUnit>>> ListAsync(ClimateAccount account, CancellationToken cancellationToken)
    {
        var (status, response) = await CallAsync(account, HttpMethod.Get, List, null, cancellationToken);
        return new(status, status == ClimateStatus.Ok ? ThinqMapping.Units(response) : null);
    }

    public async Task<ClimateFetch<ClimateProfile>> ProfileAsync(ClimateAccount account, string makerId, CancellationToken cancellationToken)
    {
        var (status, response) = await CallAsync(account, HttpMethod.Get, Device(makerId, "profile"), null, cancellationToken);
        return new(status, status == ClimateStatus.Ok ? ThinqMapping.Profile(response) : null);
    }

    public async Task<ClimateFetch<ClimateState>> StateAsync(
        ClimateAccount account, string makerId, ClimateProfile profile, CancellationToken cancellationToken)
    {
        var (status, response) = await CallAsync(account, HttpMethod.Get, Device(makerId, "state"), null, cancellationToken);
        return new(status, status == ClimateStatus.Ok ? ThinqMapping.State(response, profile) : null);
    }

    public async Task<ClimateStatus> SendAsync(
        ClimateAccount account, string makerId, ClimateOrder order, CancellationToken cancellationToken) =>
        (await CallAsync(account, HttpMethod.Post, Device(makerId, "control"), ThinqMapping.Payload(order), cancellationToken)).Status;

    private static string Device(string makerId, string action) => Device(string.Empty, makerId, action);

    private static string Device(string area, string makerId, string action) => $"devices/{area}{Uri.EscapeDataString(makerId)}/{action}";

    private async Task<(ClimateStatus Status, JsonElement Response)> CallAsync(
        ClimateAccount account, HttpMethod method, string path, JsonObject? body, CancellationToken cancellationToken,
        Func<string?, ClimateStatus>? statusOf = null)
    {
        if (!CanServe(account.Country))
        {
            return (ClimateStatus.TokenRefused, default);
        }

        using var request = new HttpRequestMessage(method, new Uri($"https://api-{ThinqRegions.Of(account.Country)}.lgthinq.com/{path}"));
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", account.Token);
        request.Headers.Add("x-country", account.Country);
        request.Headers.Add("x-message-id", Base64Url.EncodeToString(Guid.NewGuid().ToByteArray()));
        request.Headers.Add("x-client-id", account.ClientId);
        request.Headers.Add("x-api-key", options.Value.ApiKey is { Length: > 0 } configured ? configured : PublicApiKey);
        request.Headers.Add("x-service-phase", "OP");
        if (body is not null)
        {
            request.Headers.Add("x-conditional-control", "true");
            request.Content = JsonContent.Create(body);
        }

        try
        {
            using var response = await http.SendAsync(request, cancellationToken);
            using var document = await JsonDocument.ParseAsync(
                await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
            var root = document.RootElement;
            if (response.IsSuccessStatusCode && root.ValueKind == JsonValueKind.Object)
            {
                return (ClimateStatus.Ok, root.TryGetProperty("response", out var value) ? value.Clone() : default);
            }

            var code = root.ValueKind == JsonValueKind.Object && root.TryGetProperty("error", out var error)
                && error.ValueKind == JsonValueKind.Object && error.TryGetProperty("code", out var found) && found.ValueKind == JsonValueKind.String
                    ? found.GetString()
                    : null;
            var status = statusOf is null ? ThinqMapping.StatusOf(code, path == List) : statusOf(code);

            // Só o número do código chega ao log: o texto que veio de fora fica de fora.
            LogRefused(logger, status, int.TryParse(code, out var number) ? number : (int)response.StatusCode);
            return (status, default);
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException
            || (ex is TaskCanceledException && !cancellationToken.IsCancellationRequested))
        {
            LogUnreachable(logger, ex.GetType().Name);
            return (ClimateStatus.Failed, default);
        }
    }
}
