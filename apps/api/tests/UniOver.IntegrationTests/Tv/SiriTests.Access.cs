using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class SiriTests
{
    [Fact]
    public async Task AValidActionOutsideTheKeysScope_Returns403_IsAuditedAsDenied_AndNothingGoesToTheAgent()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup, new { name = "só volume", tvId = setup.TvId, actions = VolumeOnly });
        await using var agent = await app.ConnectAndWaitAsync();

        foreach (var body in new object[]
        {
            new { tv = setup.TvId, action = "volume_down" },
            new { tv = setup.TvId, action = "power_off" },
            new { tv = setup.TvId, action = "key", key = "HOME" },
            new { tv = setup.TvId, action = "app", app = setup.AppId },
        })
        {
            using var response = await TriggerAsync(app, token, body);
            response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        await using var db = app.Db();
        var denied = await db.CommandAudit.AsNoTracking().Where(a => a.Command == TvCommandNames.SiriDenied).ToListAsync(Ct);
        denied.Should().HaveCount(4).And.OnlyContain(a => a.ErrorCode == "out_of_scope" && !a.Ok && a.UserId == setup.OwnerId);
        denied.Select(a => a.Detail).Should().BeEquivalentTo("volume_down", "power_off", "key:HOME", $"app:{setup.AppId}");
        (await db.CommandAudit.CountAsync(a => a.Command == TvCommandNames.Key || a.Command == TvCommandNames.PowerOff, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task TheKey_DoesNotOpenAnyOtherRouteOfTheApi()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);

        foreach (var (method, url) in new[]
        {
            (HttpMethod.Get, "/api/v1/tv/state"),
            (HttpMethod.Post, "/api/v1/tv/keys"),
            (HttpMethod.Post, "/api/v1/tv/power/off"),
            (HttpMethod.Get, TokensUrl),
            (HttpMethod.Get, "/api/v1/identity/me"),
        })
        {
            // Nem no cabeçalho próprio, nem no Authorization: a chave não é uma sessão.
            using var viaHeader = new HttpRequestMessage(method, url);
            viaHeader.Headers.Add("X-Atalho-Token", token);
            using var first = await app.Client.SendAsync(viaHeader, Ct);
            first.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"{method} {url} com a chave no cabeçalho do atalho");

            using var viaBearer = new HttpRequestMessage(method, url);
            viaBearer.Headers.Authorization = new("Bearer", token);
            using var second = await app.Client.SendAsync(viaBearer, Ct);
            second.StatusCode.Should().Be(HttpStatusCode.Unauthorized, $"{method} {url} com a chave como Bearer");
        }
    }

    [Fact]
    public async Task ASessionJwtIsNotAKey_AndAKeyIsNotASession()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);

        using var withJwt = await TriggerAsync(app, app.Login.AccessToken, new { tv = setup.TvId, action = "volume_up" });

        withJwt.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    // ---- limite ----

    [Fact]
    public async Task TheTriggerRoute_IsLimitedByIp_AndCountsTheWrongKeysToo()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { SiriPermitted = 3 });

        for (var i = 0; i < 3; i++)
        {
            using var wrong = await TriggerAsync(app, "atalho_errada", new { action = "volume_up" });
            wrong.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        using var limited = await TriggerAsync(app, "atalho_errada", new { action = "volume_up" });
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        limited.Headers.Contains("Retry-After").Should().BeTrue();

        // Outro IP tem balde próprio.
        using var other = await TriggerAsync(app, "atalho_errada", new { action = "volume_up" }, forwardedFor: "198.51.100.77");
        other.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }
}
