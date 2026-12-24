using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Tests.Security;

public sealed class AccountRecoverySecretsTests
{
    [Fact]
    public void TotpMatchesRfcVectorAndRejectsReuse()
    {
        var secret = Encoding.ASCII.GetBytes("12345678901234567890");
        var now = DateTimeOffset.FromUnixTimeSeconds(59);
        Assert.Equal("287082", TotpCodes.AtStep(secret, 1));
        Assert.Equal(1, TotpCodes.Match(secret, "287082", now));
        Assert.Null(TotpCodes.Match(secret, "287082", now, lastAcceptedStep: 1));
        Assert.Null(TotpCodes.Match(secret, "287O82", now));
    }

    [Fact]
    public void TotpProvisioningUsesAccountLabelAndSecret()
    {
        var secret = TotpCodes.NewSecret();
        var encoded = TotpCodes.ToBase32(secret);
        Assert.Equal(32, encoded.Length);
        var uri = TotpCodes.ProvisioningUri("owner@example.test", secret);
        Assert.Contains("secret=" + encoded, uri, StringComparison.Ordinal);
        Assert.Contains("UniOver%3Aowner%40example.test", uri, StringComparison.Ordinal);
        Assert.Contains("digits=6&period=30", uri, StringComparison.Ordinal);
    }

    [Fact]
    public void EncryptedTotpSecretBelongsOnlyToItsAccount()
    {
        var protector = new TotpSecretProtector(RandomNumberGenerator.GetBytes(32));
        var owner = Guid.NewGuid();
        var secret = TotpCodes.NewSecret();
        var encrypted = protector.Protect(owner, secret);
        Assert.NotEqual(secret, encrypted);
        Assert.Equal(secret, protector.Unprotect(owner, encrypted));
        Assert.ThrowsAny<CryptographicException>(() => protector.Unprotect(Guid.NewGuid(), encrypted));
        encrypted[^1] ^= 1;
        Assert.ThrowsAny<CryptographicException>(() => protector.Unprotect(owner, encrypted));
    }

    [Fact]
    public void RecoveryCodeIsRandomHashedAndStrictlyParsed()
    {
        var first = RecoveryCodes.Generate();
        var second = RecoveryCodes.Generate();
        Assert.Equal(32, first.Code.Length);
        Assert.NotEqual(first.Code, second.Code);
        Assert.Equal(first.Hash, RecoveryCodes.Hash(first.Code));
        Assert.Null(RecoveryCodes.Hash(first.Code + "x"));
        Assert.NotEqual(first.Hash, RecoveryCodes.Hash("00000000000000000000000000000000"));
    }

    [Fact]
    public async Task EmailDeliveryStaysOffWithoutExplicitConfiguration()
    {
        var sender = new ResendRecoveryEmailSender(new HttpClient(), Options.Create(new PasswordRecoveryEmailOptions()),
            NullLogger<ResendRecoveryEmailSender>.Instance);
        Assert.False(sender.Available);
        Assert.False(await sender.TrySendAsync("owner@example.test", "token", CancellationToken.None));
        Assert.False(new PasswordRecoveryEmailOptions { Enabled = true }.IsValid());
        Assert.True(new PasswordRecoveryEmailOptions { Enabled = false }.IsValid());
    }

    private static PasswordRecoveryEmailOptions GmailSettings() => new()
    {
        Enabled = true, Provider = "Gmail", From = "uniover@gmail.com",
        AppBaseUrl = "https://uniover.onrender.com", GmailClientId = "client-id",
        GmailClientSecret = "client-secret", GmailRefreshToken = "long-lived-token",
    };

    private static HttpResponseMessage Json(System.Net.HttpStatusCode code, string body) =>
        new(code) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    [Fact]
    public async Task GmailSendsRecoveryLinkThroughHttpsWithoutExposingTheRefreshToken()
    {
        var requests = new List<(string Url, string? Authorization, string Body)>();
        using var http = new HttpClient(new StubHandler(async request =>
        {
            var body = await request.Content!.ReadAsStringAsync();
            requests.Add((request.RequestUri!.ToString(), request.Headers.Authorization?.ToString(), body));
            return request.RequestUri.Host == "oauth2.googleapis.com"
                ? Json(System.Net.HttpStatusCode.OK, "{\"access_token\":\"short-lived-token\",\"expires_in\":3599}")
                : new HttpResponseMessage(System.Net.HttpStatusCode.OK);
        }));
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(),
            NullLogger<GmailRecoveryEmailSender>.Instance);

        Assert.True(await sender.TrySendAsync("owner@example.test", "reset-token", CancellationToken.None));
        Assert.Equal(2, requests.Count);
        Assert.Equal("https://oauth2.googleapis.com/token", requests[0].Url);
        Assert.Contains("refresh_token=long-lived-token", requests[0].Body, StringComparison.Ordinal);
        Assert.Equal("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", requests[1].Url);
        Assert.Equal("Bearer short-lived-token", requests[1].Authorization);
        Assert.DoesNotContain("long-lived-token", requests[1].Body, StringComparison.Ordinal);
        using var json = JsonDocument.Parse(requests[1].Body);
        var raw = json.RootElement.GetProperty("raw").GetString()!;
        var mime = Encoding.UTF8.GetString(Convert.FromBase64String(raw.Replace('-', '+').Replace('_', '/') + new string('=', (4 - raw.Length % 4) % 4)));
        Assert.Contains("To: owner@example.test", mime, StringComparison.Ordinal);
        Assert.Contains("From: uniover@gmail.com", mime, StringComparison.Ordinal);
        var html = Encoding.UTF8.GetString(Convert.FromBase64String(mime.Split("\r\n\r\n", 2)[1].Trim()));
        Assert.Contains("https://uniover.onrender.com/redefinir-senha#token=reset-token", html, StringComparison.Ordinal);
    }

    [Fact]
    public async Task GmailReusesTheAccessTokenUntilItExpires()
    {
        var tokenCalls = 0;
        var time = new ManualTime();
        using var http = new HttpClient(new StubHandler(request =>
        {
            if (request.RequestUri!.Host != "oauth2.googleapis.com") return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK));
            tokenCalls++;
            return Task.FromResult(Json(System.Net.HttpStatusCode.OK, "{\"access_token\":\"t" + tokenCalls + "\",\"expires_in\":3600}"));
        }));
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(time),
            NullLogger<GmailRecoveryEmailSender>.Instance);

        Assert.True(await sender.TrySendAsync("a@example.test", "x", CancellationToken.None));
        Assert.True(await sender.TrySendAsync("b@example.test", "y", CancellationToken.None));
        Assert.Equal(1, tokenCalls);
        time.Advance(TimeSpan.FromMinutes(59));
        Assert.True(await sender.TrySendAsync("c@example.test", "z", CancellationToken.None));
        Assert.Equal(2, tokenCalls);
    }

    [Fact]
    public async Task GmailRevokedGrantFailsQuietlyWithoutLeakingAddressOrToken()
    {
        var sendCalls = 0;
        using var http = new HttpClient(new StubHandler(request =>
        {
            if (request.RequestUri!.Host != "oauth2.googleapis.com") { sendCalls++; return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)); }
            return Task.FromResult(Json(System.Net.HttpStatusCode.BadRequest, "{\"error\":\"invalid_grant\",\"error_description\":\"Token has been expired or revoked.\"}"));
        }));
        var logger = new ListLogger<GmailRecoveryEmailSender>();
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(), logger);

        Assert.False(await sender.TrySendAsync("owner@example.test", "reset-token", CancellationToken.None));
        Assert.Equal(0, sendCalls);
        var logged = string.Join("\n", logger.Messages);
        Assert.Contains("invalid_grant", logged, StringComparison.Ordinal);
        foreach (var secret in new[] { "owner@example.test", "reset-token", "long-lived-token", "client-secret" })
            Assert.DoesNotContain(secret, logged, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(429, "{}")]
    [InlineData(403, "{\"error\":{\"errors\":[{\"reason\":\"rateLimitExceeded\"}]}}")]
    [InlineData(401, "{}")]
    [InlineData(500, "{}")]
    public async Task GmailSendRejectionReturnsFalseAndLogsOnlyTheStatus(int status, string body)
    {
        using var http = new HttpClient(new StubHandler(request =>
            Task.FromResult(request.RequestUri!.Host == "oauth2.googleapis.com"
                ? Json(System.Net.HttpStatusCode.OK, "{\"access_token\":\"short\",\"expires_in\":3600}")
                : Json((System.Net.HttpStatusCode)status, body))));
        var logger = new ListLogger<GmailRecoveryEmailSender>();
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(), logger);

        Assert.False(await sender.TrySendAsync("owner@example.test", "reset-token", CancellationToken.None));
        var logged = string.Join("\n", logger.Messages);
        Assert.Contains(status.ToString(System.Globalization.CultureInfo.InvariantCulture), logged, StringComparison.Ordinal);
        Assert.DoesNotContain("owner@example.test", logged, StringComparison.Ordinal);
        Assert.DoesNotContain("short", logged, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(2, false)]
    public async Task GmailRefreshesARejectedAccessTokenAndRetriesOnce(int rejections, bool delivered)
    {
        var tokenCalls = 0;
        var authorizations = new List<string?>();
        using var http = new HttpClient(new StubHandler(request =>
        {
            if (request.RequestUri!.Host == "oauth2.googleapis.com")
            {
                tokenCalls++;
                return Task.FromResult(Json(System.Net.HttpStatusCode.OK, "{\"access_token\":\"t" + tokenCalls + "\",\"expires_in\":3600}"));
            }
            authorizations.Add(request.Headers.Authorization?.ToString());
            return Task.FromResult(new HttpResponseMessage(authorizations.Count <= rejections
                ? System.Net.HttpStatusCode.Unauthorized : System.Net.HttpStatusCode.OK));
        }));
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(),
            NullLogger<GmailRecoveryEmailSender>.Instance);

        Assert.Equal(delivered, await sender.TrySendAsync("owner@example.test", "reset-token", CancellationToken.None));
        Assert.Equal(["Bearer t1", "Bearer t2"], authorizations);
    }

    [Fact]
    public async Task GmailTimeoutReturnsFalse()
    {
        using var http = new HttpClient(new StubHandler(_ => throw new TaskCanceledException("timeout")));
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(),
            NullLogger<GmailRecoveryEmailSender>.Instance);
        Assert.False(await sender.TrySendAsync("owner@example.test", "reset-token", CancellationToken.None));
    }

    [Fact]
    public async Task GmailRejectsHeaderInjectionAndBadConfiguration()
    {
        var calls = 0;
        using var http = new HttpClient(new StubHandler(_ => { calls++; return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)); }));
        var sender = new GmailRecoveryEmailSender(http, Options.Create(GmailSettings()), new GmailAccessTokenCache(),
            NullLogger<GmailRecoveryEmailSender>.Instance);
        Assert.False(await sender.TrySendAsync("owner@example.test\r\nBcc: other@example.test", "t", CancellationToken.None));
        Assert.Equal(0, calls);

        var bad = GmailSettings(); bad.From = "bad\r\nBcc: x";
        Assert.False(bad.IsValid());
        bad = GmailSettings(); bad.GmailRefreshToken = " ";
        Assert.False(bad.IsValid());
        bad = GmailSettings(); bad.Provider = "Smtp";
        Assert.False(bad.IsValid());
        bad = GmailSettings(); bad.Provider = "gmail";
        Assert.True(bad.IsValid());
        Assert.True(GmailSettings().IsValid());
        Assert.True(new PasswordRecoveryEmailOptions
        {
            Enabled = true, ApiKey = "resend-key", From = "UniOver <conta@example.test>", AppBaseUrl = "https://uniover.onrender.com",
        }.IsValid());
    }

    private sealed class ManualTime : TimeProvider
    {
        private DateTimeOffset now = new(2026, 12, 15, 12, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => now;
        public void Advance(TimeSpan by) => now += by;
    }

    private sealed class ListLogger<T> : Microsoft.Extensions.Logging.ILogger<T>
    {
        public List<string> Messages { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(Microsoft.Extensions.Logging.LogLevel logLevel) => true;
        public void Log<TState>(Microsoft.Extensions.Logging.LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId,
            TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Messages.Add(formatter(state, exception) + (exception is null ? "" : exception.ToString()));
    }

    private sealed class StubHandler(Func<HttpRequestMessage, Task<HttpResponseMessage>> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) => send(request);
    }
}
