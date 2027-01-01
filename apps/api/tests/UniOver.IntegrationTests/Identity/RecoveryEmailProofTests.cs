using System.Collections.Concurrent;
using System.Net;
using System.Text;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity;

/// <summary>The owner proves that the recovery e-mail leaves: one message to their own address and a fixed result code.</summary>
[Collection(PostgresGroup.Name)]
public sealed class RecoveryEmailProofTests(PostgresFixture postgres)
{
    private const string Route = "/api/v1/identity/auth/password/recovery/availability";
    private const string Sender = "sender@example.test";
    private const string ProviderAnswer = "provider-answer-zeta";
    private const string ApiKey = "resend-key-zeta";
    private const string ClientSecret = "gmail-secret-zeta";
    private const string RefreshToken = "gmail-refresh-zeta";
    private const string AccessToken = "gmail-access-zeta";

    [Fact]
    public async Task Disabled_AnswersDisabled_AndSendsNothing()
    {
        using var provider = new FakeProvider(_ => Answer(HttpStatusCode.OK));
        await using var app = await StartAsync(provider, null);

        await ExpectAsync(app, "disabled");

        provider.Requests.Should().BeEmpty();
    }

    [Theory]
    [InlineData("Resend")]
    [InlineData("Gmail")]
    public async Task Accepted_AnswersSent_ToTheAddressOfTheOwnerOnly(string name)
    {
        using var provider = new FakeProvider(_ => Answer(HttpStatusCode.OK));
        await using var app = await StartAsync(provider, name);

        await ExpectAsync(app, "sent");

        var (_, body) = provider.Requests.Should().ContainSingle(r => r.Path != "/token").Subject;
        var message = name == "Gmail" ? DecodeGmail(body) : body;
        message.Should().Contain(app.OwnerEmail).And.NotContain("redefinir-senha", "a test message carries no reset link");
    }

    [Theory]
    [InlineData("Resend", HttpStatusCode.UnprocessableEntity)]
    [InlineData("Gmail", HttpStatusCode.Forbidden)]
    public async Task ProviderRefusal_AnswersRefused(string name, HttpStatusCode status)
    {
        using var provider = new FakeProvider(_ => Answer(status));
        await using var app = await StartAsync(provider, name);

        await ExpectAsync(app, "refused");
    }

    [Fact]
    public async Task RevokedGmailAuthorization_AnswersRefused()
    {
        using var provider = new FakeProvider(_ => throw new InvalidOperationException("nothing is sent without a token"))
        {
            Token = () => Answer(HttpStatusCode.BadRequest, $$"""{"error":"invalid_grant","error_description":"{{ProviderAnswer}}"}"""),
        };
        await using var app = await StartAsync(provider, "Gmail");

        await ExpectAsync(app, "refused");
    }

    [Theory]
    [InlineData("Resend", typeof(TaskCanceledException))]
    [InlineData("Resend", typeof(HttpRequestException))]
    [InlineData("Gmail", typeof(TaskCanceledException))]
    [InlineData("Gmail", typeof(HttpRequestException))]
    public async Task TimeoutOrNetworkFailure_AnswersUnreachable(string name, Type failure)
    {
        using var provider = new FakeProvider(_ => throw (Exception)Activator.CreateInstance(failure, ProviderAnswer)!);
        await using var app = await StartAsync(provider, name);

        await ExpectAsync(app, "unreachable");
    }

    [Fact]
    public async Task NonOwner_Gets403_AndNothingIsSent()
    {
        using var provider = new FakeProvider(_ => Answer(HttpStatusCode.OK));
        await using var app = await StartAsync(provider, "Resend");
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        using var response = await app.SendAsync(HttpMethod.Post, Route, bearer: guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        provider.Requests.Should().BeEmpty();
    }

    [Theory]
    [InlineData(null, "Recovery e-mail is off.")]
    [InlineData("Resend", "Recovery e-mail is on, provider Resend.")]
    [InlineData("gmail", "Recovery e-mail is on, provider Gmail.")]
    public async Task Start_LogsOneLineWithTheStateAndTheProvider(string? name, string expected)
    {
        using var provider = new FakeProvider(_ => Answer(HttpStatusCode.OK));
        await using var app = await StartAsync(provider, name);

        app.Logs.Lines.Where(line => line.Contains("Recovery e-mail is ", StringComparison.Ordinal))
            .Should().ContainSingle().Which.Should().Contain(expected);
        AssertNoSecret(string.Join('\n', app.Logs.Lines));
    }

    /// <summary>Asks for the proof as the owner and checks the code, the body and everything that was logged because of it.</summary>
    private static async Task ExpectAsync(PasskeyApp app, string result)
    {
        var owner = await app.LoginAsync();
        var before = app.Logs.Lines.Count;

        using var response = await app.SendAsync(HttpMethod.Post, Route, bearer: owner.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        body.Should().Be($$"""{"result":"{{result}}"}""");
        var logged = string.Join('\n', app.Logs.Lines.Skip(before));
        AssertNoSecret(logged);

        // EF writes the parameters of its queries at Debug in this test host; the lines of the module are what matters here.
        string.Join('\n', app.Logs.Lines.Skip(before).Where(l => l.Contains("UniOver.Modules.Identity.Security", StringComparison.Ordinal)))
            .Should().NotContain(app.OwnerEmail);
    }

    private static void AssertNoSecret(string text)
    {
        foreach (var secret in new[] { ApiKey, ClientSecret, RefreshToken, AccessToken, Sender, ProviderAnswer })
        {
            text.Should().NotContain(secret);
        }
    }

    private Task<PasskeyApp> StartAsync(FakeProvider provider, string? name)
    {
        const string Section = "Modules:Identity:RecoveryEmail:";
        var settings = new Dictionary<string, string?>();
        if (name is not null)
        {
            settings[Section + "Enabled"] = "true";
            settings[Section + "Provider"] = name;
            settings[Section + "From"] = Sender;
            settings[Section + "AppBaseUrl"] = "https://uniover.example.test";
            settings[Section + "ApiKey"] = ApiKey + "\n"; // Pasted in a host panel with the line break.
            settings[Section + "GmailClientId"] = "gmail-client";
            settings[Section + "GmailClientSecret"] = ClientSecret;
            settings[Section + "GmailRefreshToken"] = RefreshToken;
        }

        return PasskeyApp.StartAsync(postgres, new PasskeyAppOptions
        {
            Extra = settings,
            ConfigureServices = services => services.ConfigureAll<HttpClientFactoryOptions>(
                options => options.HttpMessageHandlerBuilderActions.Add(builder => builder.PrimaryHandler = provider)),
        });
    }

    private static HttpResponseMessage Answer(HttpStatusCode status, string? body = null) =>
        new(status) { Content = new StringContent(body ?? $$"""{"message":"{{ProviderAnswer}}"}""") };

    private static string DecodeGmail(string body)
    {
        using var json = System.Text.Json.JsonDocument.Parse(body);
        var mime = Encoding.UTF8.GetString(System.Buffers.Text.Base64Url.DecodeFromChars(json.RootElement.GetProperty("raw").GetString()!));
        var parts = mime.Split("\r\n\r\n", 2);
        return parts[0] + "\n" + Encoding.UTF8.GetString(Convert.FromBase64String(parts[1].Trim()));
    }

    /// <summary>The provider: it issues the Gmail access token and answers the send with what the test says.</summary>
    private sealed class FakeProvider(Func<HttpRequestMessage, HttpResponseMessage> send) : HttpMessageHandler
    {
        public ConcurrentQueue<(string Path, string Body)> Requests { get; } = new();

        public Func<HttpResponseMessage> Token { get; init; } =
            () => Answer(HttpStatusCode.OK, $$"""{"access_token":"{{AccessToken}}","expires_in":3600}""");

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var path = request.RequestUri!.AbsolutePath;
            Requests.Enqueue((path, request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken)));
            return path == "/token" ? Token() : send(request);
        }
    }
}
