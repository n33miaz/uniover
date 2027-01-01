using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Mail;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace UniOver.Modules.Identity.Security;

/// <summary>Entrega do link de recuperação. O segredo nunca vai para logs, auditoria ou resposta HTTP.</summary>
internal interface IRecoveryEmailSender
{
    bool Available { get; }
    Task<bool> TrySendAsync(string email, string token, CancellationToken cancellationToken);

    /// <summary>Sends a message with no link, to prove that the configured provider delivers.</summary>
    Task<RecoveryEmailResult> SendTestAsync(string email, CancellationToken cancellationToken);
}

/// <summary>How a send ended: <c>Refused</c> is any answer that is not an acceptance, <c>Unreachable</c> is no answer.</summary>
internal enum RecoveryEmailResult { Sent, Disabled, Refused, Unreachable }

/// <summary>The text of the messages, the same for every provider.</summary>
internal static class RecoveryEmailMessages
{
    public const string ResetSubject = "Redefinir a senha do UniOver";
    public const string TestSubject = "Teste de envio do UniOver";
    public const string TestHtml =
        "<p>O envio de e-mails de recuperação de senha está funcionando.</p><p>Esta mensagem é só um teste: não há nada a fazer.</p>";

    public static string ResetHtml(PasswordRecoveryEmailOptions settings, string token)
    {
        var url = settings.AppBaseUrl!.TrimEnd('/') + "/redefinir-senha#token=" + Uri.EscapeDataString(token);
        return $"<p>Recebemos um pedido de nova senha. O link vale por 20 minutos.</p><p><a href=\"{HtmlEncoder.Default.Encode(url)}\">Escolher outra senha</a></p><p>Se não foi você, ignore este e-mail.</p>";
    }
}

/// <summary>Envio por API HTTP; o serviço permanece desativado até chave, remetente e domínio verificados.</summary>
internal sealed partial class ResendRecoveryEmailSender(
    HttpClient http, IOptions<PasswordRecoveryEmailOptions> options,
    ILogger<ResendRecoveryEmailSender> logger) : IRecoveryEmailSender
{
    private readonly PasswordRecoveryEmailOptions settings = options.Value;

    public bool Available => settings.Enabled;

    public async Task<bool> TrySendAsync(string email, string token, CancellationToken cancellationToken) =>
        Available && await SendAsync(
            email, RecoveryEmailMessages.ResetSubject, RecoveryEmailMessages.ResetHtml(settings, token), cancellationToken)
            == RecoveryEmailResult.Sent;

    public async Task<RecoveryEmailResult> SendTestAsync(string email, CancellationToken cancellationToken) =>
        Available
            ? await SendAsync(email, RecoveryEmailMessages.TestSubject, RecoveryEmailMessages.TestHtml, cancellationToken)
            : RecoveryEmailResult.Disabled;

    private async Task<RecoveryEmailResult> SendAsync(string email, string subject, string html, CancellationToken cancellationToken)
    {
        if (!PasswordRecoveryEmailOptions.ValidAddress(email)) return RecoveryEmailResult.Refused;
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://api.resend.com/emails");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.ApiKey!.Trim());
        request.Content = JsonContent.Create(new
        {
            from = settings.From,
            to = new[] { email },
            subject,
            html,
        });
        try
        {
            using var response = await http.SendAsync(request, cancellationToken);
            if (response.IsSuccessStatusCode) return RecoveryEmailResult.Sent;

            LogRefused((int)response.StatusCode);
            return RecoveryEmailResult.Refused;
        }
        catch (HttpRequestException error)
        {
            LogFailed(error.GetType().Name);
            return RecoveryEmailResult.Unreachable;
        }
        catch (TaskCanceledException error) when (!cancellationToken.IsCancellationRequested)
        {
            LogFailed(error.GetType().Name);
            return RecoveryEmailResult.Unreachable;
        }
    }

    [LoggerMessage(EventId = 1, Level = LogLevel.Warning, Message = "Resend recovery send refused with status {Status}.")]
    private partial void LogRefused(int status);

    [LoggerMessage(EventId = 2, Level = LogLevel.Warning, Message = "Resend recovery send failed: {ErrorType}.")]
    private partial void LogFailed(string errorType);
}

/// <summary>Guarda o access token do Gmail até perto do vencimento, para não renovar a cada mensagem.</summary>
internal sealed class GmailAccessTokenCache(TimeProvider? time = null) : IDisposable
{
    private static readonly TimeSpan Margin = TimeSpan.FromMinutes(1);
    private readonly TimeProvider clock = time ?? TimeProvider.System;
    private readonly SemaphoreSlim gate = new(1, 1);
    private string? token;
    private DateTimeOffset expiresAt;

    public async Task<string?> GetAsync(Func<CancellationToken, Task<(string? Token, TimeSpan Lifetime)>> refresh, CancellationToken cancellationToken)
    {
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (token is not null && clock.GetUtcNow() < expiresAt) return token;
            var (fresh, lifetime) = await refresh(cancellationToken);
            if (fresh is null) { token = null; return null; }
            token = fresh;
            expiresAt = clock.GetUtcNow() + (lifetime > Margin ? lifetime - Margin : TimeSpan.Zero);
            return token;
        }
        finally { gate.Release(); }
    }

    public void Invalidate() => token = null;

    public void Dispose() => gate.Dispose();
}

/// <summary>
/// Envio direto pela Gmail API via HTTPS (escopo gmail.send), sem SMTP nem Apps Script. Falhas viram
/// <c>false</c>; o log recebe só o código de status ou o código OAuth, nunca endereço, link ou credencial.
/// </summary>
internal sealed partial class GmailRecoveryEmailSender(
    HttpClient http, IOptions<PasswordRecoveryEmailOptions> options, GmailAccessTokenCache tokens,
    ILogger<GmailRecoveryEmailSender> logger) : IRecoveryEmailSender
{
    private readonly PasswordRecoveryEmailOptions settings = options.Value;

    public bool Available => settings.Enabled;

    public async Task<bool> TrySendAsync(string email, string token, CancellationToken cancellationToken) =>
        Available && await SendAsync(
            email, RecoveryEmailMessages.ResetSubject, RecoveryEmailMessages.ResetHtml(settings, token), cancellationToken)
            == RecoveryEmailResult.Sent;

    public async Task<RecoveryEmailResult> SendTestAsync(string email, CancellationToken cancellationToken) =>
        Available
            ? await SendAsync(email, RecoveryEmailMessages.TestSubject, RecoveryEmailMessages.TestHtml, cancellationToken)
            : RecoveryEmailResult.Disabled;

    // The subject goes to the MIME header as it is: keep it ASCII.
    private async Task<RecoveryEmailResult> SendAsync(string email, string subject, string html, CancellationToken cancellationToken)
    {
        if (!PasswordRecoveryEmailOptions.ValidAddress(email)) return RecoveryEmailResult.Refused;
        try
        {
            var accessToken = await tokens.GetAsync(RefreshAsync, cancellationToken);
            if (accessToken is null) return RecoveryEmailResult.Refused;

            var mime = $"From: {settings.From}\r\nTo: {email}\r\nSubject: {subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{Convert.ToBase64String(Encoding.UTF8.GetBytes(html))}\r\n";
            var raw = Convert.ToBase64String(Encoding.UTF8.GetBytes(mime)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
            var status = await PostAsync(raw, accessToken, cancellationToken);
            if (status == 401)
            {
                // O Google pode invalidar o access token antes do vencimento anunciado: renova e tenta uma vez.
                tokens.Invalidate();
                accessToken = await tokens.GetAsync(RefreshAsync, cancellationToken);
                if (accessToken is null) return RecoveryEmailResult.Refused;
                status = await PostAsync(raw, accessToken, cancellationToken);
                if (status == 401) tokens.Invalidate();
            }
            if (status is >= 200 and < 300) return RecoveryEmailResult.Sent;

            if (status is 403 or 429)
                LogQuota(status);
            else
                LogSendFailed(status);
            return RecoveryEmailResult.Refused;
        }
        catch (HttpRequestException) { LogNetwork(); return RecoveryEmailResult.Unreachable; }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        { LogTimeout(); return RecoveryEmailResult.Unreachable; }
        catch (JsonException) { LogUnreadable(); return RecoveryEmailResult.Refused; }
    }

    private async Task<int> PostAsync(string raw, string accessToken, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        request.Content = JsonContent.Create(new { raw });
        using var response = await http.SendAsync(request, cancellationToken);
        return (int)response.StatusCode;
    }

    [LoggerMessage(EventId = 1,Level = LogLevel.Warning, Message = "Gmail recovery send refused with status {Status}; the sending quota may be exhausted.")]
    private partial void LogQuota(int status);

    [LoggerMessage(EventId = 2, Level = LogLevel.Warning, Message = "Gmail recovery send failed with status {Status}.")]
    private partial void LogSendFailed(int status);

    [LoggerMessage(EventId = 3, Level = LogLevel.Warning, Message = "Gmail recovery send failed: network error.")]
    private partial void LogNetwork();

    [LoggerMessage(EventId = 4, Level = LogLevel.Warning, Message = "Gmail recovery send failed: timeout.")]
    private partial void LogTimeout();

    [LoggerMessage(EventId = 5, Level = LogLevel.Warning, Message = "Gmail recovery send failed: unreadable token response.")]
    private partial void LogUnreadable();

    [LoggerMessage(EventId = 6, Level = LogLevel.Error, Message = "Gmail authorization is revoked or expired (invalid_grant); issue a new refresh token.")]
    private partial void LogRevoked();

    [LoggerMessage(EventId = 7, Level = LogLevel.Warning, Message = "Gmail token refresh failed with status {Status}, error {Error}.")]
    private partial void LogRefreshFailed(int status, string error);

    [LoggerMessage(EventId = 8, Level = LogLevel.Warning, Message = "Gmail token refresh returned no access token.")]
    private partial void LogNoToken();

    private async Task<(string? Token, TimeSpan Lifetime)> RefreshAsync(CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://oauth2.googleapis.com/token")
        {
            Content = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["client_id"] = settings.GmailClientId!,
                ["client_secret"] = settings.GmailClientSecret!,
                ["refresh_token"] = settings.GmailRefreshToken!,
                ["grant_type"] = "refresh_token",
            }),
        };
        using var response = await http.SendAsync(request, cancellationToken);
        using var json = await JsonDocument.ParseAsync(
            await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
        var root = json.RootElement;
        if (!response.IsSuccessStatusCode)
        {
            var code = root.ValueKind == JsonValueKind.Object && root.TryGetProperty("error", out var error) &&
                error.ValueKind == JsonValueKind.String ? error.GetString() : null;
            // Only the known OAuth codes reach the log: any other text of the provider stays out of it.
            code = code is "invalid_grant" or "invalid_client" or "invalid_request" or "unauthorized_client"
                or "unsupported_grant_type" or "invalid_scope" ? code : "unknown";
            if (code == "invalid_grant")
                LogRevoked();
            else
                LogRefreshFailed((int)response.StatusCode, code);
            return (null, TimeSpan.Zero);
        }
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("access_token", out var access) ||
            access.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(access.GetString()))
        {
            LogNoToken();
            return (null, TimeSpan.Zero);
        }
        var seconds = root.TryGetProperty("expires_in", out var life) && life.ValueKind == JsonValueKind.Number &&
            life.TryGetInt32(out var value) && value > 0 ? value : 300;
        return (access.GetString(), TimeSpan.FromSeconds(seconds));
    }
}

public sealed class PasswordRecoveryEmailOptions
{
    public bool Enabled { get; set; }
    /// <summary><c>Resend</c> (padrão) ou <c>Gmail</c>; a escolha vem só da configuração.</summary>
    public string Provider { get; set; } = "Resend";
    public string? ApiKey { get; set; }
    public string? From { get; set; }
    public string? AppBaseUrl { get; set; }
    public string? GmailClientId { get; set; }
    public string? GmailClientSecret { get; set; }
    public string? GmailRefreshToken { get; set; }

    internal bool UsesGmail => string.Equals(Provider, "Gmail", StringComparison.OrdinalIgnoreCase);

    public bool IsValid()
    {
        if (!Enabled) return true;
        if (!Uri.TryCreate(AppBaseUrl, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps ||
            uri.Query.Length != 0 || uri.Fragment.Length != 0) return false;
        if (UsesGmail)
            return ValidAddress(From) && !string.IsNullOrWhiteSpace(GmailClientId) &&
                !string.IsNullOrWhiteSpace(GmailClientSecret) && !string.IsNullOrWhiteSpace(GmailRefreshToken);
        return string.Equals(Provider, "Resend", StringComparison.OrdinalIgnoreCase) &&
            !string.IsNullOrWhiteSpace(ApiKey) && !string.IsNullOrWhiteSpace(From) &&
            !From.Contains('\r') && !From.Contains('\n');
    }

    internal static bool ValidAddress(string? value) =>
        !string.IsNullOrWhiteSpace(value) && !value.Contains('\r') && !value.Contains('\n') &&
        MailAddress.TryCreate(value, out var address) && address.Address == value;
}
