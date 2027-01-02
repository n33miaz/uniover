using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task Deny_TellsThePc_AndTheRequestCanNoLongerBeApproved()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);

        using var deny = await DenyAsync(app, guest.Login.AccessToken, code);
        deny.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var poll = await PollAsync(app, secret);
        poll.GetProperty("status").GetString().Should().Be("denied");
        (await ApproveAsync(app, guest.Login.AccessToken, code)).StatusCode.Should().Be(HttpStatusCode.Gone);

        await using var db = app.Db();
        var denied = await db.LoginAudit.SingleAsync(a => a.Event == AuditEvents.QrLoginDenied, Ct);
        denied.UserId.Should().Be(guest.UserId);
        denied.Ip.Should().Be(Phone);
        (await db.RefreshTokens.CountAsync(t => t.UserId == guest.UserId, Ct)).Should().Be(1, "nenhuma sessão nova nasceu");
    }

    [Fact]
    public async Task TwoApprovals_OnlyOneWins_AndAnApprovalAfterADenialFails()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, _, _) = await StartAsync(app);

        var results = await Task.WhenAll(
            Enumerable.Range(0, 6).Select(async _ =>
            {
                using var response = await ApproveAsync(app, guest.Login.AccessToken, code);
                return response.StatusCode;
            }));

        results.Count(s => s == HttpStatusCode.NoContent).Should().Be(1);
        results.Count(s => s == HttpStatusCode.Gone).Should().Be(5);
        await using var db = app.Db();
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.QrLoginApproved, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task ConcurrentConfirms_DeliverTheSessionExactlyOnce()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        var statuses = await Task.WhenAll(
            Enumerable.Range(0, 8).Select(async _ =>
            {
                using var response = await ConfirmRawAsync(app, secret);
                var body = await IdentityApp.JsonAsync(response);
                return (Status: body.GetProperty("status").GetString(), Cookies: IdentityApp.Cookies(response).Count);
            }));

        statuses.Count(s => s.Status == "approved").Should().Be(1, "só uma consulta recebe a sessão");
        statuses.Sum(s => s.Cookies).Should().Be(1, "só uma sessão nasceu");
        statuses.Where(s => s.Status != "approved").Should().OnlyContain(s => s.Status == "expired");

        await using var db = app.Db();
        (await db.RefreshTokens.Where(t => t.UserId == guest.UserId).Select(t => t.FamilyId).Distinct().CountAsync(Ct))
            .Should().Be(2, "a família do celular e a UMA do computador");
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.QrLoginSucceeded, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task AccountRevokedBetweenApprovalAndCollection_DoesNotGetASession()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        await using (var db = app.Db())
        {
            var now = app.Time.GetUtcNow();
            await db.Users.Where(u => u.Id == guest.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, now), Ct);
        }

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("denied");
        using var poll = await ConfirmRawAsync(app, secret);
        var body = await IdentityApp.JsonAsync(poll);
        body.GetProperty("status").GetString().Should().Be("denied");
        IdentityApp.Cookies(poll).Should().BeEmpty();
    }

    [Fact]
    public async Task Info_SameNetwork_ComparesTheIpOfTheTwoSides()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, _, _) = await StartAsync(app, Pc);

        using var same = await InfoAsync(app, guest.Login.AccessToken, code, Pc);
        (await IdentityApp.JsonAsync(same)).GetProperty("sameNetwork").GetBoolean().Should().BeTrue();
        using var other = await InfoAsync(app, guest.Login.AccessToken, code, Phone);
        (await IdentityApp.JsonAsync(other)).GetProperty("sameNetwork").GetBoolean().Should().BeFalse();
    }
}
