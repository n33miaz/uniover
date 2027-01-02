using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task FullFlow_GuestScansWithAFreshSession_ThePcGetsItsOwnSessionOnce()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);

        var (code, secret, started) = await StartAsync(app);
        started.GetProperty("expiresIn").GetInt32().Should().Be(120);
        code.Should().HaveLength(16);

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("pending");

        // O celular vê o aparelho do computador e que a sessão é recente (nenhuma prova extra).
        using var info = await InfoAsync(app, guest.Login.AccessToken, code);
        info.StatusCode.Should().Be(HttpStatusCode.OK);
        var shown = await IdentityApp.JsonAsync(info);
        shown.GetProperty("userAgent").GetString().Should().Be(PcAgent);
        shown.GetProperty("verification").GetString().Should().Be("none");
        shown.GetProperty("sameNetwork").GetBoolean().Should().BeFalse("o celular está em outro IP");

        using var approve = await ApproveAsync(app, guest.Login.AccessToken, code);
        approve.StatusCode.Should().Be(HttpStatusCode.NoContent);

        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("approved");
        using var poll = await ConfirmRawAsync(app, secret);
        poll.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await IdentityApp.JsonAsync(poll);
        body.GetProperty("status").GetString().Should().Be("approved");
        var access = body.GetProperty("accessToken").GetString()!;
        body.GetProperty("expiresIn").GetInt32().Should().Be(600);
        var cookie = IdentityApp.Cookies(poll).Should().ContainSingle().Which;
        cookie.Name.Should().Be("uo_rt");
        cookie.Has("httponly").Should().BeTrue();
        cookie.Has("secure").Should().BeTrue();
        cookie.Get("samesite").Should().Be("strict");
        cookie.Get("path").Should().Be("/api/v1/identity/auth");

        // A sessão do PC é uma sessão normal da MESMA conta (papel de convidado, nada além disso), e renova como as outras.
        using var me = await app.GetAsync("/api/v1/identity/me", bearer: access);
        me.StatusCode.Should().Be(HttpStatusCode.OK);
        (await IdentityApp.JsonAsync(me)).GetProperty("role").GetString().Should().Be("guest");
        using var refreshed = await app.RefreshRawAsync(cookie.Value);
        refreshed.StatusCode.Should().Be(HttpStatusCode.OK);

        // Consumo único: o mesmo segredo não rende outra sessão, e o motivo não aparece (igual a um segredo que nunca existiu).
        var again = await PollAsync(app, secret);
        again.GetProperty("status").GetString().Should().Be("expired");
        (again.TryGetProperty("accessToken", out var token) ? token.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);

        await using var db = app.Db();
        var request = await db.QrLoginRequests.SingleAsync(Ct);
        request.ConsumedAt.Should().NotBeNull();
        request.ApprovedBy.Should().Be(guest.UserId);

        // Duas famílias de sessão da conta: a do celular e a do PC (a do PC com o IP e o aparelho do COMPUTADOR).
        var sessions = await db.RefreshTokens.Where(t => t.UserId == guest.UserId).ToListAsync(Ct);
        sessions.Select(t => t.FamilyId).Distinct().Should().HaveCount(2);
        sessions.Should().Contain(t => t.Ip == Pc && t.UserAgent == PcAgent);
    }

    [Fact]
    public async Task Poll_AfterApproval_ShowsTheAccount_ButOpensNoSessionUntilThePcConfirms()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        using var poll = await PollRawAsync(app, secret);
        IdentityApp.Cookies(poll).Should().BeEmpty("a late poll answer must never write a session cookie");
        var body = await IdentityApp.JsonAsync(poll);
        body.GetProperty("status").GetString().Should().Be("approved");
        (body.TryGetProperty("accessToken", out var token) ? token.ValueKind : JsonValueKind.Null).Should().Be(JsonValueKind.Null);
        var account = body.GetProperty("account");
        account.GetProperty("email").GetString().Should().Be(guest.Email);
        account.GetProperty("displayName").GetString().Should().NotBeNullOrWhiteSpace();

        // Nothing was consumed: the PC can still confirm, and only the confirmation opens the session.
        (await PollAsync(app, secret)).GetProperty("status").GetString().Should().Be("approved");
        using var confirm = await ConfirmRawAsync(app, secret);
        confirm.StatusCode.Should().Be(HttpStatusCode.OK);
        IdentityApp.Cookies(confirm).Should().ContainSingle(c => c.Name == "uo_rt");
    }

    [Fact]
    public async Task Confirm_WhenTheBrowserAlreadyHoldsALiveSession_KeepsItsCookieAndOpensNothing()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        // The PC signed in with a password in the meantime: its refresh cookie travels with the confirmation.
        var owner = await app.LoginAsync();
        using var confirm = await ConfirmRawAsync(app, secret, cookie: "uo_rt=" + owner.RefreshSecret);
        confirm.StatusCode.Should().Be(HttpStatusCode.Conflict);
        IdentityApp.Cookies(confirm).Should().BeEmpty();

        await using var db = app.Db();
        (await db.QrLoginRequests.SingleAsync(Ct)).ConsumedAt.Should().BeNull();
        (await db.RefreshTokens.CountAsync(t => t.UserId == guest.UserId && t.Ip == Pc, Ct)).Should().Be(0);
        using var refreshed = await app.RefreshRawAsync(owner.RefreshSecret);
        refreshed.StatusCode.Should().Be(HttpStatusCode.OK);

        // A dead cookie (signed out) does not block the confirmation.
        using var stale = await ConfirmRawAsync(app, secret, cookie: "uo_rt=unknown" + Guid.NewGuid().ToString("N"));
        stale.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task OwnerWithoutPasskey_OnAFreshSession_AlsoConfirmsWithoutAnyExtraStep()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var owner = await app.LoginAsync();
        var (code, secret, _) = await StartAsync(app);

        using var approve = await ApproveAsync(app, owner.AccessToken, code);
        approve.StatusCode.Should().Be(HttpStatusCode.NoContent);

        using var poll = await ConfirmRawAsync(app, secret);
        var access = (await IdentityApp.JsonAsync(poll)).GetProperty("accessToken").GetString()!;
        using var me = await app.GetAsync("/api/v1/identity/me", bearer: access);
        (await IdentityApp.JsonAsync(me)).GetProperty("role").GetString().Should().Be("owner");
    }
}
