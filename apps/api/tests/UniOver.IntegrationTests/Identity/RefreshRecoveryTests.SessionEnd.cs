using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity;

public sealed partial class RefreshRecoveryTests
{
    [Fact]
    public async Task Challenge_AfterLogout_Returns401()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var login = await app.LoginAsync(device: device);
        (await app.RefreshRawAsync(login.RefreshSecret)).Dispose();
        (await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: login.AccessToken)).Dispose();
        app.Time.Advance(TimeSpan.FromSeconds(30));

        using var response = await app.ChallengeRawAsync(login.RefreshSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await using var db = app.Db();
        (await db.RefreshRecoveryChallenges.CountAsync(Ct)).Should().Be(0, "sessão encerrada não ganha desafio");
    }

    [Fact]
    public async Task Recovery_DoesNotRevive_ASessionThatWasLoggedOutAfterTheLostResponse()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        (await scene.App.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: scene.Login.AccessToken)).Dispose();

        using var response = await scene.App.ChallengeRawAsync(scene.OldSecret);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Logout_WhileARecoveryIsRotating_LeavesNoActiveToken()
    {
        await using var scene = await LostResponse.StartAsync(postgres);
        var app = scene.App;
        var (challenge, family) = await app.ChallengeAsync(scene.OldSecret);
        var proof = scene.Device.Sign(family, challenge);
        await RotationHold.InstallAsync(app);

        var recovery = app.RefreshWithProofAsync(scene.OldSecret, challenge, proof);
        await RotationHold.WaitUntilPausedAsync(app);
        var logout = app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/logout", bearer: scene.Login.AccessToken);

        using var recovered = await recovery;
        using var loggedOut = await logout;

        recovered.StatusCode.Should().Be(HttpStatusCode.OK);
        loggedOut.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var db = app.Db();
        (await db.RefreshTokens.AsNoTracking().ToListAsync(Ct)).Should().HaveCount(3)
            .And.OnlyContain(t => t.RevokedAt != null, "o sucessor da recuperação foi revogado pelo Sair");
        var successor = IdentityApp.Cookies(recovered).Single(c => c.Name == "uo_rt").Value;
        (await app.RefreshRawAsync(successor)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Challenge_ForAPausedGuest_SaysPaused_AndRecordsNoReuse(bool resumed)
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        using var device = new TestDevice();
        var (_, invite) = await Guests.GuestSeed.InsertInviteAsync(app.Database, app.Time.GetUtcNow());
        using var accepted = await Guests.GuestSeed.AcceptAsync(
            app.Client, invite, Guests.GuestSeed.NewEmail(), Guests.GuestSeed.NewPassword(), device: device);
        var login = await Guests.GuestSeed.ReadLoginAsync(accepted);
        (await app.RefreshRawAsync(login.RefreshSecret)).Dispose(); // the response never reaches the device
        app.Time.Advance(TimeSpan.FromSeconds(30));

        Guid guestId;
        await using (var db = app.Db())
        {
            guestId = (await TokenOfAsync(db, login.RefreshSecret)).UserId;
        }

        var owner = await app.LoginAsync();
        var route = $"/api/v1/identity/guests/{guestId}/";
        using var pause = await app.SendAsync(HttpMethod.Post, route + "pause", bearer: owner.AccessToken);
        pause.StatusCode.Should().Be(HttpStatusCode.NoContent);
        if (resumed)
        {
            using var resume = await app.SendAsync(HttpMethod.Post, route + "resume", bearer: owner.AccessToken);
            resume.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var challenge = await app.ChallengeRawAsync(login.RefreshSecret);

        challenge.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var type = (await IdentityApp.JsonAsync(challenge)).GetProperty("type").GetString();
        if (resumed)
        {
            type.Should().NotEndWith("/guest-paused");
        }
        else
        {
            type.Should().EndWith("/guest-paused");
        }

        IdentityApp.Cookies(challenge).Should().Contain(c => c.Name == "uo_rt" && c.Value.Length == 0);
        await using var check = app.Db();
        (await check.LoginAudit.CountAsync(a => a.Event == AuditEvents.RefreshReuseDetected, Ct)).Should().Be(0);
        (await check.RefreshTokens.AsNoTracking().Where(t => t.UserId == guestId).ToListAsync(Ct))
            .Should().OnlyContain(t => t.RevokedReason == RevokeReasons.GuestPaused);
    }
}
