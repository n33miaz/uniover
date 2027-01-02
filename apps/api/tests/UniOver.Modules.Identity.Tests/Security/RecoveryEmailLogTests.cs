using System.Collections.Concurrent;
using System.Net;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Tests.Security;

public sealed class RecoveryEmailLogTests
{
    private const string Address = "owner@example.test";
    private const string Token = "reset-token";

    [Fact]
    public async Task ResendRefusedSendLogsOnlyTheStatus()
    {
        using var logs = new LogCapture();
        await using var services = Services(logs);
        using var http = new HttpClient(new StubHandler(() => new HttpResponseMessage(HttpStatusCode.UnprocessableEntity)
        {
            Content = new StringContent($"{{\"message\":\"{Address} {Token}\"}}"),
        }));

        Assert.False(await Resend(services, http).TrySendAsync(Address, Token, CancellationToken.None));

        AssertLogged(logs, "422");
    }

    [Theory]
    [InlineData(typeof(HttpRequestException))]
    [InlineData(typeof(TaskCanceledException))]
    public async Task ResendTransportFailureLogsOnlyTheExceptionType(Type type)
    {
        using var logs = new LogCapture();
        await using var services = Services(logs);
        using var http = new HttpClient(new StubHandler(() => throw Failure(type)));

        Assert.False(await Resend(services, http).TrySendAsync(Address, Token, CancellationToken.None));

        AssertLogged(logs, type.Name);
    }

    [Fact]
    public async Task WorkerLogsARefusedSend()
    {
        using var logs = new LogCapture();

        await RunWorkerAsync(logs, () => Task.FromResult(false));

        AssertLogged(logs, "not delivered");
    }

    [Fact]
    public async Task WorkerLogsOnlyTheExceptionType()
    {
        using var logs = new LogCapture();

        await RunWorkerAsync(logs, () => throw Failure(typeof(InvalidOperationException)));

        AssertLogged(logs, nameof(InvalidOperationException));
    }

    [Fact]
    public async Task GmailRefreshLogsAnUnknownErrorCodeAsUnknown()
    {
        using var logs = new LogCapture();
        await using var services = Services(logs);
        using var tokens = new GmailAccessTokenCache();
        using var http = new HttpClient(new StubHandler(() => new HttpResponseMessage(HttpStatusCode.BadRequest)
        {
            Content = new StringContent("{\"error\":\"leaked_provider_text\"}"),
        }));

        Assert.False(await Gmail(services, http, tokens).TrySendAsync(Address, Token, CancellationToken.None));

        AssertLogged(logs, "error unknown");
        Assert.DoesNotContain(logs.Messages, m => m.Contains("leaked_provider_text", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("\"3600\"")]
    [InlineData("null")]
    public async Task GmailRefreshWithALifetimeThatIsNotANumberUsesTheDefault(string expiresIn)
    {
        using var logs = new LogCapture();
        await using var services = Services(logs);
        var clock = new ManualClock();
        using var tokens = new GmailAccessTokenCache(clock);
        var refreshes = 0;
        var calls = 0;
        using var http = new HttpClient(new StubHandler(request =>
        {
            calls++;
            if (request.RequestUri!.Host != "oauth2.googleapis.com") return new HttpResponseMessage(HttpStatusCode.OK);
            refreshes++;
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent($"{{\"access_token\":\"t\",\"expires_in\":{expiresIn}}}"),
            };
        }));
        var sender = Gmail(services, http, tokens);

        Assert.True(await sender.TrySendAsync(Address, Token, CancellationToken.None));
        // 300 s less the one minute margin of the cache.
        clock.Now += TimeSpan.FromSeconds(239);
        Assert.True(await sender.TrySendAsync(Address, Token, CancellationToken.None));
        Assert.Equal(1, refreshes);
        clock.Now += TimeSpan.FromSeconds(2);
        Assert.True(await sender.TrySendAsync(Address, Token, CancellationToken.None));
        Assert.Equal(2, refreshes);
        Assert.Equal(5, calls);
    }

    private static GmailRecoveryEmailSender Gmail(IServiceProvider services, HttpClient http, GmailAccessTokenCache tokens) =>
        ActivatorUtilities.CreateInstance<GmailRecoveryEmailSender>(services, http, tokens, Options.Create(new PasswordRecoveryEmailOptions
        {
            Enabled = true, Provider = "Gmail", From = "conta@example.test", AppBaseUrl = "https://uniover.example.test",
            GmailClientId = "client-id", GmailClientSecret = "client-secret", GmailRefreshToken = "refresh-value",
        }));

    private static async Task RunWorkerAsync(LogCapture logs, Func<Task<bool>> send)
    {
        await using var services = Services(logs, new StubSender(send));
        var queue = new RecoveryEmailQueue();
        using var worker = ActivatorUtilities.CreateInstance<RecoveryEmailWorker>(services, queue);
        await worker.StartAsync(CancellationToken.None);
        Assert.True(queue.TryQueue(Address, Token));
        var logged = await logs.Written.WaitAsync(TimeSpan.FromSeconds(5));
        await worker.StopAsync(CancellationToken.None);
        Assert.True(logged, "the worker logged nothing");
    }

    private static ServiceProvider Services(LogCapture logs, IRecoveryEmailSender? sender = null)
    {
        var services = new ServiceCollection().AddLogging(logging => logging.AddProvider(logs));
        if (sender is not null) services.AddSingleton(sender);
        return services.BuildServiceProvider();
    }

    private static ResendRecoveryEmailSender Resend(IServiceProvider services, HttpClient http) =>
        ActivatorUtilities.CreateInstance<ResendRecoveryEmailSender>(services, http, Options.Create(new PasswordRecoveryEmailOptions
        {
            Enabled = true, ApiKey = "resend-key", From = "conta@example.test", AppBaseUrl = "https://uniover.example.test",
        }));

    // The message carries the secrets on purpose: logging the exception itself would leak them.
    private static Exception Failure(Type type) => (Exception)Activator.CreateInstance(type, $"{Address} {Token}")!;

    private static void AssertLogged(LogCapture logs, string expected)
    {
        var logged = string.Join("\n", logs.Messages);
        Assert.Contains(expected, logged, StringComparison.Ordinal);
        foreach (var secret in new[] { Address, Token, "resend-key" })
            Assert.DoesNotContain(secret, logged, StringComparison.Ordinal);
    }

    private sealed class ManualClock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UnixEpoch;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class StubSender(Func<Task<bool>> send) : IRecoveryEmailSender
    {
        public bool Available => true;
        public Task<bool> TrySendAsync(string email, string token, CancellationToken cancellationToken) => send();
        public Task<RecoveryEmailResult> SendTestAsync(string email, CancellationToken cancellationToken) => throw new NotSupportedException();
    }

    private sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> send) : HttpMessageHandler
    {
        public StubHandler(Func<HttpResponseMessage> send) : this(_ => send()) { }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(send(request));
    }

    private sealed class LogCapture : ILoggerProvider, ILogger
    {
        public ConcurrentQueue<string> Messages { get; } = new();
        public SemaphoreSlim Written { get; } = new(0);

        public ILogger CreateLogger(string categoryName) => this;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            Messages.Enqueue(formatter(state, exception) + exception);
            Written.Release();
        }

        public void Dispose() => Written.Dispose();
    }
}
