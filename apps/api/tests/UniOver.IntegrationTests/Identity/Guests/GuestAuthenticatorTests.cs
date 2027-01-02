using System.Net;
using System.Net.Http.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Features.Totp;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.Guests;

[Collection(PostgresGroup.Name)]
public sealed class GuestAuthenticatorTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Guest_EnrollsTheAuthenticatorAndRecoversThePasswordWithACode_OverHttp_WithoutAnyStepUp()
    {
        var key = IdentityApp.NewKey();
        await using var app = await IdentityApp.StartAsync(postgres, new IdentityAppOptions
        {
            Extra = new Dictionary<string, string?> { ["Modules:Identity:TotpKey"] = key },
        });
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        var token = guest.Login.AccessToken;

        using var before = await app.SendAsync(HttpMethod.Get, "/api/v1/identity/me/totp", bearer: token);
        before.StatusCode.Should().Be(HttpStatusCode.OK);
        (await before.Content.ReadFromJsonAsync<TotpStatusResponse>(Ct))!.Active.Should().BeFalse();

        using var started = await app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/me/totp/start", new { password = guest.Password }, bearer: token);
        started.StatusCode.Should().Be(HttpStatusCode.OK);

        string code;
        await using (var db = app.Db())
        {
            var factor = await db.TotpFactors.SingleAsync(f => f.UserId == guest.UserId, Ct);
            var secret = new TotpSecretProtector(Convert.FromBase64String(key)).Unprotect(guest.UserId, factor.EncryptedSecret);
            code = TotpCodes.AtStep(secret, app.Time.GetUtcNow().ToUnixTimeSeconds() / 30);
        }

        using var confirmed = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/me/totp/confirm", new { code }, bearer: token);
        confirmed.StatusCode.Should().Be(HttpStatusCode.OK);
        var recoveryCodes = (await confirmed.Content.ReadFromJsonAsync<ConfirmTotpResponse>(Ct))!.RecoveryCodes;
        recoveryCodes.Should().HaveCount(10);

        var newPassword = IdentityApp.NewPassword();
        using var recovered = await app.SendAsync(
            HttpMethod.Post, "/api/v1/identity/me/password/recover-with-code",
            new { recoveryCode = recoveryCodes[0], newPassword }, bearer: token);

        // Só o dono passa pela reconfirmação com a passkey; para ele a troca vale de primeira (204, não 403).
        recovered.StatusCode.Should().Be(HttpStatusCode.NoContent);
        using var oldPassword = await app.LoginRawAsync(guest.Email, guest.Password);
        using var freshPassword = await app.LoginRawAsync(guest.Email, newPassword);
        oldPassword.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        freshPassword.StatusCode.Should().Be(HttpStatusCode.PreconditionRequired, "a senha nova vale, mas agora falta o código do autenticador");
    }
}
