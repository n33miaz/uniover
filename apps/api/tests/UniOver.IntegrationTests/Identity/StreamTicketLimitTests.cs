using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity;

/// <summary>O bilhete do fluxo tem um balde só dele, por conta; sair nunca é recusado por limite.</summary>
[Collection(PostgresGroup.Name)]
public sealed class StreamTicketLimitTests(PostgresFixture postgres)
{
    private const string Ticket = "/api/v1/identity/auth/stream-ticket";
    private const string Logout = "/api/v1/identity/auth/logout";

    private Task<PasskeyApp> StartAsync() => PasskeyApp.StartAsync(postgres, new PasskeyAppOptions
    {
        Extra = new Dictionary<string, string?>
        {
            ["RateLimiting:stream-ticket:Permitted"] = "2",
            ["RateLimiting:commands:Permitted"] = "1",
        },
    });

    private static async Task<HttpStatusCode> PostAsync(PasskeyApp app, string url, string bearer)
    {
        using var response = await app.SendAsync(HttpMethod.Post, url, bearer: bearer);
        return response.StatusCode;
    }

    [Fact]
    public async Task Ticket_IsRateLimited_PerAccount_WithRetryAfter()
    {
        await using var app = await StartAsync();
        var owner = await app.LoginAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        (await PostAsync(app, Ticket, owner.AccessToken)).Should().Be(HttpStatusCode.OK);
        (await PostAsync(app, Ticket, owner.AccessToken)).Should().Be(HttpStatusCode.OK, "o balde dos comandos, já no teto de um, não conta aqui");
        using (var refused = await app.SendAsync(HttpMethod.Post, Ticket, bearer: owner.AccessToken))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
            refused.Headers.RetryAfter.Should().NotBeNull();
        }

        // O balde é por conta: a outra pessoa, do mesmo endereço, segue livre.
        (await PostAsync(app, Ticket, guest.Login.AccessToken)).Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Logout_EndsTheSession_EvenWithTheLimitsOfTheAccountSpent()
    {
        await using var app = await StartAsync();
        var owner = await app.LoginAsync();
        for (var i = 0; i < 2; i++)
        {
            await PostAsync(app, Ticket, owner.AccessToken);
            await PostAsync(app, "/api/v1/identity/sessions/others/revoke", owner.AccessToken);
        }

        (await PostAsync(app, Ticket, owner.AccessToken)).Should().Be(HttpStatusCode.TooManyRequests);
        (await PostAsync(app, "/api/v1/identity/sessions/others/revoke", owner.AccessToken)).Should().Be(HttpStatusCode.TooManyRequests);

        (await PostAsync(app, Logout, owner.AccessToken)).Should().Be(HttpStatusCode.NoContent);
        (await PostAsync(app, Ticket, owner.AccessToken)).Should().NotBe(HttpStatusCode.OK, "a sessão acabou");
    }
}
