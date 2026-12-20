using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Host;

/// <summary>
/// With the database unreachable, a route that needs it answers 503 with Retry-After (the client can tell an outage from a
/// bug and retry later) within the connection timeout, instead of 500 or hanging.
/// </summary>
public sealed class DatabaseOutageTests
{
    // A local port with no listener refuses at once, without DNS or an external network.
    private const string RefusingDatabase = "Host=127.0.0.1;Port=1;Database=d;Username=u;Password=segredo-do-banco";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static HttpRequestMessage Login() => new(HttpMethod.Post, "/api/v1/identity/auth/login")
    {
        Content = JsonContent.Create(new { email = "outage@uniover.test", password = "qualquer-senha-123" }),
        Headers = { { "X-UniOver-Client", "web" } },
    };

    [Fact]
    public async Task Login_WithTheDatabaseRefusing_Returns503WithRetryAfter()
    {
        var settings = new Dictionary<string, string?> { ["ConnectionStrings:Default"] = RefusingDatabase };
        await using var factory = new EdgeFactory("Production", settings);
        using var client = factory.CreateClient();

        using var request = Login();
        using var response = await client.SendAsync(request, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        response.Headers.RetryAfter.Should().NotBeNull();
        response.Headers.RetryAfter!.Delta.Should().Be(TimeSpan.FromSeconds(DatabaseOutageOptions.DefaultRetryAfterSeconds));
        var body = await response.Content.ReadAsStringAsync(Ct);
        body.Should().Contain("service-unavailable");
        body.Should().NotContain("127.0.0.1").And.NotContain("segredo-do-banco");
    }

    [Fact]
    public async Task Login_WithTheDatabaseSilent_Returns503WithinTheConnectionTimeout()
    {
        // Accepts the connection and never answers: only the connection timeout ends the wait.
        const int timeoutSeconds = 2;
        using var database = new SilentDatabase();
        var settings = new Dictionary<string, string?>
        {
            ["ConnectionStrings:Default"] = database.ConnectionString,
            ["Database:ConnectionTimeoutSeconds"] = timeoutSeconds.ToString(System.Globalization.CultureInfo.InvariantCulture),
        };
        await using var factory = new EdgeFactory("Production", settings);
        using var client = factory.CreateClient();

        using var request = Login();
        var clock = Stopwatch.StartNew();
        using var response = await client.SendAsync(request, Ct).WaitAsync(TimeSpan.FromSeconds(60), Ct);
        clock.Stop();

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        response.Headers.RetryAfter.Should().NotBeNull();
        // Wide slack for a loaded test machine; a request stuck on the database would take the full minute.
        clock.Elapsed.Should().BeLessThan(TimeSpan.FromSeconds(timeoutSeconds + 10));
    }

    [Fact]
    public void DefaultConnectionTimeout_AnswersBeforeAClientGivesUp()
    {
        // Answers an outage within a few seconds (it was 15 s) and still covers a Neon wake-up (hundreds of ms).
        new DatabaseOptions().ConnectionTimeoutSeconds.Should().BeLessThanOrEqualTo(5);
    }

    [Fact]
    public async Task RetryAfter_IsAParameter()
    {
        var settings = new Dictionary<string, string?>
        {
            ["ConnectionStrings:Default"] = RefusingDatabase,
            [DatabaseOutageOptions.SectionName + ":RetryAfterSeconds"] = "11",
        };
        await using var factory = new EdgeFactory("Production", settings);
        using var client = factory.CreateClient();

        using var request = Login();
        using var response = await client.SendAsync(request, Ct);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        response.Headers.RetryAfter!.Delta.Should().Be(TimeSpan.FromSeconds(11));
    }
}
