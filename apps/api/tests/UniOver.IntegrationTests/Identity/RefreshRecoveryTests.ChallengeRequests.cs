using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;

namespace UniOver.IntegrationTests.Identity;

public sealed partial class RefreshRecoveryTests
{
    [Fact]
    public async Task Challenge_ForATokenThatNeverRotated_NeedsNothing_AndLeavesNoChallengeBehind()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);

        using var response = await app.ChallengeRawAsync(login.RefreshSecret);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await IdentityApp.JsonAsync(response);
        body.GetProperty("challenge").ValueKind.Should().Be(System.Text.Json.JsonValueKind.Null);
        await using var db = app.Db();
        (await db.RefreshRecoveryChallenges.CountAsync(Ct)).Should().Be(0);
        (await db.RefreshTokens.CountAsync(t => t.RevokedAt != null, Ct)).Should().Be(0);
        (await app.RefreshRawAsync(login.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.OK, "o refresh comum segue valendo");
    }

    [Fact]
    public async Task Challenge_InsideTheThreeSecondTolerance_Returns409WithoutRevoking()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        (await app.RefreshRawAsync(login.RefreshSecret)).Dispose();
        app.Time.Advance(TimeSpan.FromSeconds(2));

        using var response = await app.ChallengeRawAsync(login.RefreshSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        await using var db = app.Db();
        (await db.RefreshTokens.CountAsync(t => t.RevokedAt != null, Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("lixo")]
    public async Task Challenge_WithMissingOrUnknownCookie_Returns401(string? secret)
    {
        await using var app = await IdentityApp.StartAsync(postgres);

        using var response = await app.ChallengeRawAsync(secret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Challenge_WithoutTheClientHeader_Returns400()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);

        using var response = await app.ChallengeRawAsync(login.RefreshSecret, clientHeader: false);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
