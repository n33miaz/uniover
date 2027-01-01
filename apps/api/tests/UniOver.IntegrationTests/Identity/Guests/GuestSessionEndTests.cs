using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Identity.Guests;

[Collection(PostgresGroup.Name)]
public sealed class GuestSessionEndTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task RevokedGuest_LosesTheTv_WithinTheShortJwtLifetime()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        await app.ShareDefaultTvAsync(guest.UserId);

        using var revoke = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/revoke");
        using var ticket = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/stream-ticket", bearer: guest.Login.AccessToken);
        app.Time.Advance(TimeSpan.FromMinutes(11));
        using var key = await app.SendAsync(HttpMethod.Post, "/api/v1/tv/keys", new { key = "HOME" }, bearer: guest.Login.AccessToken);

        revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        ticket.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        key.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(Ct)).Should().Be(0, "nada chegou à TV depois do prazo");
    }

    [Fact]
    public async Task OwnerSessionsAreNotAffectedByRevokingAGuest()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        using var revoke = await app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/revoke");
        using var ownerTicket = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/stream-ticket");

        revoke.StatusCode.Should().Be(HttpStatusCode.NoContent);
        ownerTicket.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task GuestLogout_RevokesOnlyTheirSession()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());

        using var logout = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: guest.Login.AccessToken);
        using var ticket = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/stream-ticket", bearer: guest.Login.AccessToken);
        using var ownerTicket = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/stream-ticket");

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        ticket.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        ownerTicket.StatusCode.Should().Be(HttpStatusCode.OK);
    }
}
