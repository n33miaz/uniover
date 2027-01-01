using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task Expiry_PollAndApproveAfterTheWindow_SeeAnExpiredRequest()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);

        app.Time.Advance(TimeSpan.FromSeconds(119));
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");
        app.Time.Advance(TimeSpan.FromSeconds(1));

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("expired");
        (await ApproveAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.Gone);
        (await InfoAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.Gone);
    }

    [Fact]
    public async Task Start_PurgesWhatAlreadyExpired()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var (_, _, _) = await StartAsync(app);
        app.Time.Advance(TimeSpan.FromMinutes(5));

        var (_, _, _) = await StartAsync(app, "203.0.113.77");

        await using var db = app.Db();
        (await db.QrLoginRequests.CountAsync(Ct)).Should().Be(1, "o pedido vencido foi apagado na abertura do novo");
    }

    [Fact]
    public async Task Approval_GivesThePcAFreshWindowToCollect_EvenWhenTheQrWasAboutToExpire()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);

        app.Time.Advance(TimeSpan.FromSeconds(118));
        (await ApproveAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.NoContent);

        app.Time.Advance(TimeSpan.FromSeconds(30));
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("approved");
    }

    [Fact]
    public async Task Poll_AfterApproval_TellsHowLongTheAccountCanStillBeConfirmed()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await PollAsync(app, secret)).TryGetProperty("expiresIn", out var pending);
        pending.ValueKind.Should().BeOneOf(JsonValueKind.Undefined, JsonValueKind.Null);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        (await PollAsync(app, secret)).GetProperty("expiresIn").GetInt32().Should().Be(60);
        app.Time.Advance(TimeSpan.FromSeconds(45));
        (await PollAsync(app, secret)).GetProperty("expiresIn").GetInt32().Should().Be(15);
    }

    [Fact]
    public async Task Approval_NotCollectedWithinTheWindow_Expires()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        app.Time.Advance(TimeSpan.FromSeconds(61));

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("expired");
    }
}
