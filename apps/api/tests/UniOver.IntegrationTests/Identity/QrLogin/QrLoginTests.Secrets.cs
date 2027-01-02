using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task Audit_RecordsBothSides_CorrelatedByTheRequestId_WithoutSecrets()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();
        using var confirmed = await ConfirmRawAsync(app, secret);
        var access = (await IdentityApp.JsonAsync(confirmed)).GetProperty("accessToken").GetString()!;

        await using var db = app.Db();
        var request = await db.QrLoginRequests.SingleAsync(Ct);
        var rows = await db.LoginAudit
            .Where(a => a.Event == AuditEvents.QrLoginApproved || a.Event == AuditEvents.QrLoginSucceeded)
            .ToListAsync(Ct);

        var approved = rows.Single(r => r.Event == AuditEvents.QrLoginApproved);
        var succeeded = rows.Single(r => r.Event == AuditEvents.QrLoginSucceeded);
        approved.UserId.Should().Be(guest.UserId);
        approved.Ip.Should().Be(Phone);
        approved.UserAgent.Should().Be(PhoneAgent);
        succeeded.UserId.Should().Be(guest.UserId);
        succeeded.Ip.Should().Be(Pc);
        succeeded.UserAgent.Should().Be(PcAgent);
        approved.Detail.Should().Be(request.Id.ToString("N"));
        succeeded.Detail.Should().Be(request.Id.ToString("N"));

        // Nem o código, nem o segredo, nem o token: nada disso vai à trilha nem ao log.
        var everything = string.Join('|', (await db.LoginAudit.ToListAsync(Ct)).Select(a => $"{a.Detail}{a.Ip}{a.UserAgent}"));
        foreach (var secretText in new[] { code, secret, access })
        {
            everything.Should().NotContain(secretText);
            app.Logs.Lines.Should().NotContain(l => l.Contains(secretText, StringComparison.Ordinal), "segredo nenhum pode ir para o log");
        }
    }

    [Fact]
    public async Task OnlyHashesAreStored_NeverTheCodeOrThePollSecret()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var (code, secret, _) = await StartAsync(app);

        await using var db = app.Db();
        var request = await db.QrLoginRequests.SingleAsync(Ct);
        request.CodeHash.Should().HaveCount(32);
        request.PollSecretHash.Should().HaveCount(32);
        Convert.ToBase64String(request.CodeHash).Should().NotContain(code);
        Convert.ToBase64String(request.PollSecretHash).Should().NotContain(secret);
        request.RequesterIp.Should().Be(Pc);
        request.RequesterUserAgent.Should().Be(PcAgent);
    }

    [Fact]
    public async Task Poll_WithAWrongSecret_LooksLikeAnExpiredOne_AndAMalformedOneIsRefused()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var (_, realSecret, _) = await StartAsync(app);
        var guess = IdentityApp.NewKey().Replace('+', '-').Replace('/', '_').TrimEnd('=');

        var wrong = await PollAsync(app, guess);
        wrong.GetProperty("status").GetString().Should().Be("expired");

        using var malformed = await PollRawAsync(app, "curto");
        malformed.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // O pedido verdadeiro segue intacto depois das tentativas.
        (await PollAsync(app, realSecret)).GetProperty("status").GetString().Should().Be("pending");
    }

    [Fact]
    public async Task Poll_AfterApproval_WithAnotherSecretOrTheCode_NeverReceivesTheSession()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        var (_, otherSecret, _) = await StartAsync(app, "203.0.113.99");
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        // O código do QR (que qualquer um que veja a tela conhece) não é segredo de consulta.
        using var withCode = await PollRawAsync(app, code);
        withCode.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PollAsync(app, otherSecret)).GetProperty("status").GetString().Should().Be("pending");
        IdentityApp.Cookies(await PollRawAsync(app, otherSecret)).Should().BeEmpty();

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("approved");
    }
}
