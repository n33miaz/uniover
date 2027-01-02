using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using NSec.Cryptography;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.UnlockApproval;

namespace UniOver.IntegrationTests.Devices.UnlockApproval;

public sealed partial class UnlockApprovalTests
{

    [Fact]
    public async Task OtherIdentities_NeverGetASignature()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));
        var guest = await app.App.NewGuestAsync(["module:pc", "pc:screen"]);

        using var anonymous = await app.App.SendAsync(HttpMethod.Post, Url(app.Agent.Id));
        using var agentToken = await ApproveAsync(app, bearer: app.Agent.Token);
        using var asGuest = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        using var cookieRequest = new HttpRequestMessage(HttpMethod.Post, Url(app.Agent.Id));
        cookieRequest.Headers.Add("Cookie", $"uo_st={await app.StreamTicketAsync()}");
        using var cookie = await app.App.Client.SendAsync(cookieRequest, Ct);

        // Administrador, com a passkey confirmada, mas o PC é de um convidado.
        await SetOwnerAsync(app, guest.UserId);
        using var administrator = await ApproveAsync(app);
        using var unknown = await ApproveAsync(app, Guid.NewGuid());

        anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        agentToken.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        cookie.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        asGuest.StatusCode.Should().Be(HttpStatusCode.NotFound);
        administrator.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await UnlockTrustTests.ShapeAsync(administrator)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal(
            "pc_unlock_refused_owner", "pc_unlock_refused_owner", "pc_unlock_refused_owner");
    }

    [Fact]
    public async Task AGuest_ApprovesTheirOwnPc_OncePerPasskeyConfirmation()
    {
        var seed = NewSeed();
        await using var app = await StartAsync(seed);
        await using var agent = await ConnectAsync(app);
        var (guest, authenticator) = await GuestOwnerAsync(app);

        using var before = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        before.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await DevicesApp.JsonAsync(before)).GetProperty("code").GetString().Should().Be("step_up_required");
        await NothingWasSentAsync(app, agent);

        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);
        var http = ApproveAsync(app, bearer: guest.Login.AccessToken);
        await AnswerCodesAsync(agent, IdOf(seed), NewCode());
        await AnswerProofsAsync(agent, true);
        using var approved = await Within(http);
        using var again = await Within(ApproveAsync(app, bearer: guest.Login.AccessToken));

        approved.StatusCode.Should().Be(HttpStatusCode.OK);
        again.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a confirmação já foi gasta");
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_passkey", "pc_unlock_approved", "pc_unlock_refused_passkey");
        await using var db = app.App.Db();
        (await db.PairingAudit.Where(a => a.Event == "pc_unlock_approved").Select(a => a.UserId).SingleAsync(Ct)).Should().Be(guest.UserId);
    }

    [Fact]
    public async Task AGuestPassword_DoesNotReplaceThePasskey()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var (guest, _) = await GuestOwnerAsync(app);

        using var password = await app.App.ConfirmWithPasswordRawAsync(guest.Login, guest.Password, StepUpAction);
        using var response = await ApproveAsync(app, bearer: guest.Login.AccessToken);

        password.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_passkey");
    }

    [Fact]
    public async Task AGuestWithoutThePcModule_IsRefused_EvenOnTheirOwnPcWithAConfirmation()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var (guest, authenticator) = await GuestOwnerAsync(app, "module:tv");
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);

        using var own = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        using var unknown = await ApproveAsync(app, Guid.NewGuid(), guest.Login.AccessToken);

        own.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await own.Content.ReadAsStringAsync(Ct)).Should().NotContain("step_up_required", "a recusa é da permissão, não da passkey");
        (await UnlockTrustTests.ShapeAsync(own)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_role", "pc_unlock_refused_role");
    }

    [Fact]
    public async Task APausedGuest_IsRefused_EvenWithALiveTokenAndConfirmation()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var (guest, authenticator) = await GuestOwnerAsync(app);
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);
        await using (var identity = IdentityApp.CreateContext(app.App.Database.OwnerConnection))
        {
            var changed = await identity.Users.Where(u => u.Id == guest.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, app.App.Time.GetUtcNow()), Ct);
            changed.Should().Be(1);
        }

        // Passa do cache curto da situação da conta; o token de acesso e a confirmação seguem válidos.
        app.App.Time.Advance(TimeSpan.FromMinutes(1));
        using var response = await ApproveAsync(app, bearer: guest.Login.AccessToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().NotContain("pc_unlock_approved");
    }

    [Fact]
    public async Task AGuest_OnThePcOfAnotherAccount_GetsTheAnswerOfAPcThatDoesNotExist()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        var guest = await app.App.NewGuestAsync(["module:pc"]);
        using var authenticator = new VirtualAuthenticator();
        await RegisterGuestPasskeyAsync(app, guest, authenticator);
        await app.App.ConfirmStepUpAsync(guest.Login, authenticator, StepUpAction);

        using var other = await ApproveAsync(app, bearer: guest.Login.AccessToken);
        using var unknown = await ApproveAsync(app, Guid.NewGuid(), guest.Login.AccessToken);

        other.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await UnlockTrustTests.ShapeAsync(other)).Should().Be(await UnlockTrustTests.ShapeAsync(unknown));
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_owner", "pc_unlock_refused_owner");
    }

    [Fact]
    public async Task ARevokedPc_IsNotFound()
    {
        await using var app = await StartAsync(NewSeed());
        await ConfirmAsync(app, await PasskeyAsync(app));
        (await app.App.RevokeRawAsync(app.Login, app.Agent.Id)).Dispose();

        using var response = await ApproveAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_owner");
    }

    [Fact]
    public async Task APresenceToken_IsRefused()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));
        using var issued = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{app.Agent.Slug}/presence-token", bearer: app.Agent.Token);
        var token = (await DevicesApp.JsonAsync(issued)).GetProperty("token").GetString()!;

        using var response = await ApproveAsync(app, bearer: token);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task ADisabledOwner_IsRefused_EvenWithALiveTokenAndConfirmation()
    {
        await using var app = await StartAsync(NewSeed());
        await using var agent = await ConnectAsync(app);
        await ConfirmAsync(app, await PasskeyAsync(app));
        await DisableOwnerAsync(app);

        using var response = await Within(ApproveAsync(app));

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("step_up_required", "a recusa é da conta, não da passkey");
        await NothingWasSentAsync(app, agent);
        (await AuditAsync(app)).Should().Equal("pc_unlock_refused_role");
    }
}
