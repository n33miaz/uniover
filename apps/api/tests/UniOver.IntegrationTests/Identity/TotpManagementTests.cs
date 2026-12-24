using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

/// <summary>
/// Managing the active authenticator of the own account: turning it off and renewing the recovery codes. Both ask for the
/// password and one proof (a code of the app or a recovery code).
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TotpManagementTests(PostgresFixture postgres)
{
    private const string Disable = "/api/v1/identity/me/totp/disable";
    private const string Renew = "/api/v1/identity/me/totp/recovery-codes";

    private readonly string _key = IdentityApp.NewKey();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>An account with the authenticator on, and what its person holds.</summary>
    private sealed record Person(Guid Id, string Email, string Password, string Token, byte[] Secret, IReadOnlyList<string> Codes);

    private Task<IdentityApp> StartAsync() => IdentityApp.StartAsync(postgres, new IdentityAppOptions
    {
        Extra = new Dictionary<string, string?> { ["Modules:Identity:TotpKey"] = _key },
    });

    private async Task<Person> GuestAsync(IdentityApp app)
    {
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        var (secret, codes) = await ActivateAsync(app, guest.UserId);
        return new Person(guest.UserId, guest.Email, guest.Password, guest.Login.AccessToken, secret, codes);
    }

    private async Task<Person> OwnerAsync(IdentityApp app)
    {
        var login = await app.LoginAsync();
        Guid id;
        await using (var db = app.Db())
        {
            id = (await db.Users.SingleAsync(u => u.Role == AccountRoles.Owner, Ct)).Id;
        }

        var (secret, codes) = await ActivateAsync(app, id);
        return new Person(id, app.OwnerEmail, app.OwnerPassword, login.AccessToken, secret, codes);
    }

    private async Task<(byte[] Secret, IReadOnlyList<string> Codes)> ActivateAsync(IdentityApp app, Guid userId)
    {
        var now = app.Time.GetUtcNow();
        var secret = TotpCodes.NewSecret();
        var factor = TotpFactor.Pending(
            userId, new TotpSecretProtector(Convert.FromBase64String(_key)).Protect(userId, secret), now);
        factor.Activate(-1, now);
        var codes = new List<string>();
        await using var db = app.Db();
        db.TotpFactors.Add(factor);
        for (var i = 0; i < 10; i++)
        {
            var (value, hash) = RecoveryCodes.Generate();
            codes.Add(value);
            db.AccountRecoveryCodes.Add(AccountRecoveryCode.Create(userId, hash, now));
        }

        await db.SaveChangesAsync(Ct);
        return (secret, codes);
    }

    private static string CodeNow(IdentityApp app, byte[] secret) =>
        TotpCodes.AtStep(secret, app.Time.GetUtcNow().ToUnixTimeSeconds() / 30);

    /// <summary>Six digits that match no step the server would accept now.</summary>
    private static string WrongCode(IdentityApp app, byte[] secret)
    {
        var step = app.Time.GetUtcNow().ToUnixTimeSeconds() / 30;
        var near = Enumerable.Range(-3, 7).Select(d => TotpCodes.AtStep(secret, step + d)).ToHashSet();
        return Enumerable.Range(0, 10).Select(d => new string((char)('0' + d), 6)).First(c => !near.Contains(c));
    }

    private static Task<HttpResponseMessage> SendAsync(IdentityApp app, string route, string token, object body) =>
        app.SendAsync(HttpMethod.Post, route, body, bearer: token);

    private static async Task<string?> KindAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Ct));
        return body.RootElement.TryGetProperty("type", out var type) ? type.GetString()!.Split('/')[^1] : null;
    }

    private static async Task<List<string>> NewCodesAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(Ct));
        return [.. body.RootElement.GetProperty("recoveryCodes").EnumerateArray().Select(c => c.GetString()!)];
    }

    private static async Task ConfirmStepUpAsync(IdentityApp app, Person person)
    {
        var session = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(person.Token).GetClaim("sid").Value);
        await using var db = app.Db();
        db.StepUpConfirmations.Add(StepUpConfirmation.Create(
            person.Id, session, StepUpActions.FactorManage, app.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>Nothing about the authenticator of the account changed: it is on and has the codes it had.</summary>
    private static async Task AssertUntouchedAsync(IdentityApp app, Person person, int unusedCodes = 10)
    {
        await using var db = app.Db();
        Assert.True(await db.TotpFactors.AnyAsync(f => f.UserId == person.Id && f.ActivatedAt != null, Ct));
        var hashes = person.Codes.Select(c => RecoveryCodes.Hash(c)!).ToList();
        var stored = await db.AccountRecoveryCodes.Where(c => c.UserId == person.Id).ToListAsync(Ct);
        Assert.Equal(10, stored.Count(c => hashes.Any(h => h.AsSpan().SequenceEqual(c.CodeHash))));
        Assert.Equal(10, stored.Count);
        Assert.Equal(unusedCodes, stored.Count(c => c.UsedAt == null));
        Assert.False(await db.LoginAudit.AnyAsync(
            a => a.UserId == person.Id && (a.Event == "totp_disabled" || a.Event == "totp_recovery_codes_renewed"), Ct));
    }

    [Fact]
    public async Task DisablingWithAnAppCode_LeavesThePasswordAsTheOnlyStep()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        using var disabled = await SendAsync(app, Disable, person.Token,
            new { password = person.Password, totpCode = CodeNow(app, person.Secret) });

        Assert.Equal(HttpStatusCode.NoContent, disabled.StatusCode);
        Assert.Contains("no-store", disabled.Headers.CacheControl!.ToString(), StringComparison.Ordinal);
        using var login = await app.LoginRawAsync(person.Email, person.Password);
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        await using var db = app.Db();
        Assert.False(await db.TotpFactors.AnyAsync(f => f.UserId == person.Id, Ct));
        Assert.False(await db.AccountRecoveryCodes.AnyAsync(c => c.UserId == person.Id, Ct));
        Assert.Equal(1, await db.LoginAudit.CountAsync(a => a.UserId == person.Id && a.Event == "totp_disabled", Ct));
    }

    [Fact]
    public async Task DisablingWithARecoveryCode_ThenActivatingAgain_BindsTheNewPhone()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        using var disabled = await SendAsync(app, Disable, person.Token,
            new { password = person.Password, recoveryCode = person.Codes[0] });
        Assert.Equal(HttpStatusCode.NoContent, disabled.StatusCode);

        using var started = await SendAsync(app, "/api/v1/identity/me/totp/start", person.Token, new { password = person.Password });
        Assert.Equal(HttpStatusCode.OK, started.StatusCode);
        byte[] secret;
        await using (var db = app.Db())
        {
            var factor = await db.TotpFactors.SingleAsync(f => f.UserId == person.Id, Ct);
            secret = new TotpSecretProtector(Convert.FromBase64String(_key)).Unprotect(person.Id, factor.EncryptedSecret);
        }

        Assert.NotEqual(person.Secret, secret);
        using var confirmed = await SendAsync(
            app, "/api/v1/identity/me/totp/confirm", person.Token, new { code = CodeNow(app, secret) });
        var codes = await NewCodesAsync(confirmed);
        Assert.Equal(10, codes.Distinct().Count());
        Assert.Empty(codes.Intersect(person.Codes));

        using var oldCode = await SendAsync(app, "/api/v1/identity/auth/login", person.Token,
            new { email = person.Email, password = person.Password, recoveryCode = person.Codes[1] });
        Assert.Equal(HttpStatusCode.Unauthorized, oldCode.StatusCode);
        using var newCode = await SendAsync(app, "/api/v1/identity/auth/login", person.Token,
            new { email = person.Email, password = person.Password, recoveryCode = codes[0] });
        Assert.Equal(HttpStatusCode.OK, newCode.StatusCode);
    }

    [Fact]
    public async Task Renewing_ReplacesTheWholeSet_AndShowsItOnce()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        using var renewed = await SendAsync(app, Renew, person.Token,
            new { password = person.Password, recoveryCode = person.Codes[0] });

        var codes = await NewCodesAsync(renewed);
        Assert.Contains("no-store", renewed.Headers.CacheControl!.ToString(), StringComparison.Ordinal);
        Assert.Equal(10, codes.Distinct().Count());
        Assert.Empty(codes.Intersect(person.Codes));
        await using (var db = app.Db())
        {
            Assert.Equal(10, await db.AccountRecoveryCodes.CountAsync(c => c.UserId == person.Id && c.UsedAt == null, Ct));
            Assert.Equal(10, await db.AccountRecoveryCodes.CountAsync(c => c.UserId == person.Id, Ct));
            Assert.Equal(1, await db.LoginAudit.CountAsync(
                a => a.UserId == person.Id && a.Event == "totp_recovery_codes_renewed", Ct));
            Assert.True(await db.TotpFactors.AnyAsync(f => f.UserId == person.Id && f.ActivatedAt != null, Ct));
        }

        using var old = await SendAsync(app, "/api/v1/identity/auth/login", person.Token,
            new { email = person.Email, password = person.Password, recoveryCode = person.Codes[1] });
        Assert.Equal(HttpStatusCode.Unauthorized, old.StatusCode);
        using var fresh = await SendAsync(app, "/api/v1/identity/auth/login", person.Token,
            new { email = person.Email, password = person.Password, recoveryCode = codes[0] });
        Assert.Equal(HttpStatusCode.OK, fresh.StatusCode);
    }

    [Theory]
    [InlineData(Disable)]
    [InlineData(Renew)]
    public async Task AWrongPassword_CountsAsAFailure_AndKeepsTheRecoveryCode(string route)
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        using var refused = await SendAsync(app, route, person.Token,
            new { password = IdentityApp.NewPassword(), recoveryCode = person.Codes[0] });

        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("invalid-password", await KindAsync(refused));
        await AssertUntouchedAsync(app, person);
        await AssertFailureAsync(app, person, "password");
    }

    [Theory]
    [InlineData(Disable)]
    [InlineData(Renew)]
    public async Task AWrongCode_CountsAsAFailure(string route)
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        using var refused = await SendAsync(app, route, person.Token,
            new { password = person.Password, totpCode = WrongCode(app, person.Secret) });

        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        Assert.Equal("invalid-second-factor", await KindAsync(refused));
        await AssertUntouchedAsync(app, person);
        await AssertFailureAsync(app, person, "second-factor");
    }

    private static async Task AssertFailureAsync(IdentityApp app, Person person, string reason)
    {
        await using var db = app.Db();
        Assert.Equal(1, (await db.Users.SingleAsync(u => u.Id == person.Id, Ct)).FailedLoginCount);
        Assert.Equal(reason, (await db.LoginAudit.SingleAsync(
            a => a.UserId == person.Id && a.Event == "totp_change_failed", Ct)).Detail);
    }

    [Fact]
    public async Task ACodeAlreadyUsed_IsNotAcceptedAgain()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);
        var code = CodeNow(app, person.Secret);
        using var renewed = await SendAsync(app, Renew, person.Token, new { password = person.Password, totpCode = code });
        var codes = await NewCodesAsync(renewed);

        using var sameAppCode = await SendAsync(app, Disable, person.Token, new { password = person.Password, totpCode = code });
        Assert.Equal(HttpStatusCode.Forbidden, sameAppCode.StatusCode);
        Assert.Equal("invalid-second-factor", await KindAsync(sameAppCode));

        using var signedIn = await SendAsync(app, "/api/v1/identity/auth/login", person.Token,
            new { email = person.Email, password = person.Password, recoveryCode = codes[0] });
        Assert.Equal(HttpStatusCode.OK, signedIn.StatusCode);
        using var sameRecoveryCode = await SendAsync(app, Disable, person.Token,
            new { password = person.Password, recoveryCode = codes[0] });
        Assert.Equal(HttpStatusCode.Forbidden, sameRecoveryCode.StatusCode);
        await using var db = app.Db();
        Assert.True(await db.TotpFactors.AnyAsync(f => f.UserId == person.Id && f.ActivatedAt != null, Ct));
    }

    [Theory]
    [InlineData(Disable)]
    [InlineData(Renew)]
    public async Task AnEndedSession_ChangesNothing(string route)
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);
        await using (var db = app.Db())
        {
            var now = app.Time.GetUtcNow();
            await db.RefreshTokens.Where(t => t.UserId == person.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, now), Ct);
        }

        using var refused = await SendAsync(app, route, person.Token,
            new { password = person.Password, recoveryCode = person.Codes[0] });

        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        await AssertUntouchedAsync(app, person);
    }

    [Theory]
    [InlineData(Disable)]
    [InlineData(Renew)]
    public async Task ABlockedAccount_WaitsForTheLockout(string route)
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);
        await using (var db = app.Db())
        {
            var until = app.Time.GetUtcNow().AddMinutes(5);
            await db.Users.Where(u => u.Id == person.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.LockoutUntil, until), Ct);
        }

        using var refused = await SendAsync(app, route, person.Token,
            new { password = person.Password, recoveryCode = person.Codes[0] });

        Assert.Equal(HttpStatusCode.TooManyRequests, refused.StatusCode);
        Assert.Equal("login-locked", await KindAsync(refused));
        Assert.Equal(TimeSpan.FromMinutes(5), refused.Headers.RetryAfter!.Delta);
        await AssertUntouchedAsync(app, person);
    }

    [Theory]
    [InlineData(Disable)]
    [InlineData(Renew)]
    public async Task TheOwner_ConfirmsWithThePasskeyFirst(string route)
    {
        await using var app = await StartAsync();
        var owner = await OwnerAsync(app);
        var proof = new { password = owner.Password, recoveryCode = owner.Codes[0] };

        using var refused = await SendAsync(app, route, owner.Token, proof);

        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        using (var body = JsonDocument.Parse(await refused.Content.ReadAsStringAsync(Ct)))
        {
            Assert.Equal(StepUpActions.FactorManage, body.RootElement.GetProperty("action").GetString());
        }

        await AssertUntouchedAsync(app, owner);

        // The refusal consumed nothing: the same proof is accepted after the confirmation.
        await ConfirmStepUpAsync(app, owner);
        using var accepted = await SendAsync(app, route, owner.Token, proof);
        Assert.True(accepted.IsSuccessStatusCode, accepted.StatusCode.ToString());
    }

    [Theory]
    [InlineData(Disable)]
    [InlineData(Renew)]
    public async Task WithoutAnActiveAuthenticator_ThereIsNothingToChange(string route)
    {
        await using var app = await StartAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        var (code, _) = RecoveryCodes.Generate();

        using var refused = await SendAsync(app, route, guest.Login.AccessToken,
            new { password = guest.Password, recoveryCode = code });

        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
    }

    [Theory]
    [InlineData("""{}""", "password")]
    [InlineData("""{"password":"x"}""", "code")]
    [InlineData("""{"password":"x","totpCode":"12345"}""", "code")]
    [InlineData("""{"password":"x","recoveryCode":"abc"}""", "code")]
    [InlineData("""{"password":"x","totpCode":"123456","recoveryCode":"abc"}""", "code")]
    public async Task AnIncompleteRequest_NamesTheField_AndCountsNoFailure(string body, string field)
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        foreach (var route in new[] { Disable, Renew })
        {
            using var refused = await SendAsync(app, route, person.Token, JsonSerializer.Deserialize<JsonElement>(body));
            Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
            using var problem = JsonDocument.Parse(await refused.Content.ReadAsStringAsync(Ct));
            Assert.True(problem.RootElement.GetProperty("errors").TryGetProperty(field, out _));
        }

        await AssertUntouchedAsync(app, person);
        await using var db = app.Db();
        Assert.Equal(0, (await db.Users.SingleAsync(u => u.Id == person.Id, Ct)).FailedLoginCount);
    }

    [Fact]
    public async Task TwoRenewalsAtOnce_LeaveOnlyOneSetThatWorks()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        var responses = await Task.WhenAll(
            SendAsync(app, Renew, person.Token, new { password = person.Password, recoveryCode = person.Codes[0] }),
            SendAsync(app, Renew, person.Token, new { password = person.Password, recoveryCode = person.Codes[1] }));

        // The second one finds its code gone with the old set.
        var winner = Assert.Single(responses, r => r.StatusCode == HttpStatusCode.OK);
        Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Forbidden);
        var shown = (await NewCodesAsync(winner)).Select(c => Convert.ToHexString(RecoveryCodes.Hash(c)!)).Order();
        await using var db = app.Db();
        var stored = await db.AccountRecoveryCodes.Where(c => c.UserId == person.Id && c.UsedAt == null).ToListAsync(Ct);
        Assert.Equal(shown, stored.Select(c => Convert.ToHexString(c.CodeHash)).Order());
        foreach (var response in responses) response.Dispose();
    }

    [Fact]
    public async Task DisablingAndRenewingAtOnce_NeverLeavesCodesWithoutAnAuthenticator()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);

        var responses = await Task.WhenAll(
            SendAsync(app, Disable, person.Token, new { password = person.Password, recoveryCode = person.Codes[0] }),
            SendAsync(app, Renew, person.Token, new { password = person.Password, recoveryCode = person.Codes[1] }));

        Assert.Single(responses, r => r.IsSuccessStatusCode);
        await using var db = app.Db();
        var active = await db.TotpFactors.AnyAsync(f => f.UserId == person.Id && f.ActivatedAt != null, Ct);
        var codes = await db.AccountRecoveryCodes.CountAsync(c => c.UserId == person.Id && c.UsedAt == null, Ct);
        Assert.Equal(responses[0].IsSuccessStatusCode, !active);
        Assert.Equal(active ? 10 : 0, codes);
        foreach (var response in responses) response.Dispose();
    }

    [Fact]
    public async Task AnotherAccount_IsNeverTouched()
    {
        await using var app = await StartAsync();
        var person = await GuestAsync(app);
        var other = await GuestAsync(app);

        using var foreignCode = await SendAsync(app, Disable, person.Token,
            new { password = person.Password, recoveryCode = other.Codes[0] });
        Assert.Equal(HttpStatusCode.Forbidden, foreignCode.StatusCode);
        await AssertUntouchedAsync(app, other);

        using var renewed = await SendAsync(app, Renew, person.Token,
            new { password = person.Password, recoveryCode = person.Codes[0] });
        Assert.Equal(HttpStatusCode.OK, renewed.StatusCode);
        await AssertUntouchedAsync(app, other);

        using var disabled = await SendAsync(app, Disable, person.Token,
            new { password = person.Password, totpCode = CodeNow(app, person.Secret) });
        Assert.Equal(HttpStatusCode.NoContent, disabled.StatusCode);
        await AssertUntouchedAsync(app, other);
    }
}
