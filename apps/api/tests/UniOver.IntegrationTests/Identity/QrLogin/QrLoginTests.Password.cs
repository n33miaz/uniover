using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task OldSessionWithoutPasskey_NeedsThePassword_AFreshOneDoesNot()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);

        // Passados 5 minutos a sessão do celular já não é "recente" (o JWT de 10 min ainda vale).
        app.Time.Advance(TimeSpan.FromMinutes(6));
        (code, secret, _) = await StartAsync(app);

        using var info = await InfoAsync(app, guest.Login.AccessToken, code);
        (await IdentityApp.JsonAsync(info)).GetProperty("verification").GetString().Should().Be("password");

        using var noPassword = await ApproveAsync(app, guest.Login.AccessToken, code);
        noPassword.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await IdentityApp.JsonAsync(noPassword)).GetProperty("type").GetString().Should().EndWith("/qr-reauth-required");

        using var wrong = await ApproveAsync(app, guest.Login.AccessToken, code, "senha-errada-123");
        wrong.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await IdentityApp.JsonAsync(wrong)).GetProperty("type").GetString().Should().EndWith("/invalid-password");
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending", "a senha errada não aprova nada");

        using var right = await ApproveAsync(app, guest.Login.AccessToken, code, guest.Password);
        right.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("approved");

        await using var db = app.Db();
        var failed = await db.LoginAudit.SingleAsync(a => a.Event == AuditEvents.LoginFailed, Ct);
        failed.UserId.Should().Be(guest.UserId);
        failed.Detail.Should().Be("qr-login");
        (await db.Users.SingleAsync(u => u.Id == guest.UserId, Ct)).FailedLoginCount.Should().Be(0, "o acerto zera o contador");
    }

    [Fact]
    public async Task WrongPasswordOnApproval_CountsTowardsTheSameLockoutAsTheLogin()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options(new Dictionary<string, string?> { ["RateLimiting:qr-decide:Permitted"] = "100000" }));
        var guest = await NewGuestAsync(app);
        app.Time.Advance(TimeSpan.FromMinutes(6));
        var (code, secret, _) = await StartAsync(app);

        for (var i = 0; i < 5; i++)
        {
            using var wrong = await ApproveAsync(app, guest.Login.AccessToken, code, "senha-errada-123");
            wrong.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        // Bloqueada: nem a senha certa passa agora, e quem chuta só prolonga a própria espera.
        using var locked = await ApproveAsync(app, guest.Login.AccessToken, code, guest.Password);
        locked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        locked.Headers.RetryAfter.Should().NotBeNull();
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");
    }
}
