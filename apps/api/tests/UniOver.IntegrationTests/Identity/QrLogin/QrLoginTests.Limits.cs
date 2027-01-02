using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task Start_IsRateLimitedPerIp()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options(new Dictionary<string, string?> { ["RateLimiting:qr-start:Permitted"] = "3" }));

        for (var i = 0; i < 3; i++)
        {
            await StartAsync(app);
        }

        using var blocked = await app.SendAsync(HttpMethod.Post, QrRoutes.Start, forwardedFor: Pc, userAgent: PcAgent);
        blocked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        blocked.Headers.RetryAfter.Should().NotBeNull();

        // Outro IP tem balde próprio.
        await StartAsync(app, "203.0.113.88");
    }

    [Fact]
    public async Task Poll_IsRateLimitedPerIp()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options(new Dictionary<string, string?> { ["RateLimiting:qr-poll:Permitted"] = "2" }));
        var (_, secret, _) = await StartAsync(app);

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");

        using var blocked = await PollRawAsync(app, secret);
        blocked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Decisions_AreRateLimitedPerAccount()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options(new Dictionary<string, string?> { ["RateLimiting:qr-decide:Permitted"] = "2" }));
        var guest = await NewGuestAsync(app);
        var (code, _, _) = await StartAsync(app);

        (await InfoAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await InfoAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await InfoAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Start_StopsAtTheCeilingOfOpenRequests()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options(new Dictionary<string, string?> { ["Modules:Identity:QrMaxPending"] = "2" }));

        await StartAsync(app, "203.0.113.1");
        await StartAsync(app, "203.0.113.2");

        using var blocked = await app.SendAsync(HttpMethod.Post, QrRoutes.Start, forwardedFor: "203.0.113.3", userAgent: PcAgent);
        blocked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);

        // O que vence libera lugar.
        app.Time.Advance(TimeSpan.FromMinutes(3));
        await StartAsync(app, "203.0.113.3");
    }
}
