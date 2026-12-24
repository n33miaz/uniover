using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

[Collection(PostgresGroup.Name)]
public sealed class ChangePasswordTests(PostgresFixture postgres)
{
    private const string Route = "/api/v1/identity/me/password";
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> ChangeAsync(IdentityApp app, string? access, string? current, string? next) =>
        app.SendAsync(HttpMethod.Post, Route, new { currentPassword = current, newPassword = next }, bearer: access);

    [Fact]
    public async Task ChangePreservesCurrentSession_RevokesOthersAndOldPassword_AndClearsConfirmations()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var other = await app.LoginAsync();
        var current = await app.LoginAsync();
        var newPassword = IdentityApp.NewPassword();
        var sessionId = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(current.AccessToken).GetClaim("sid").Value);

        await using (var db = app.Db())
        {
            var userId = await db.RefreshTokens.Where(t => t.FamilyId == sessionId).Select(t => t.UserId).SingleAsync(Ct);
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                userId, sessionId, StepUpActions.PermissionsChange, app.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        using var changed = await ChangeAsync(app, current.AccessToken, app.OwnerPassword, newPassword);
        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using (var verifyRevocation = app.Db())
        {
            (await verifyRevocation.RefreshTokens.Where(t => t.FamilyId != sessionId)
                .AnyAsync(t => t.RevokedReason == RevokeReasons.PasswordChanged, Ct)).Should().BeTrue();
        }
        (await app.RefreshRawAsync(other.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await app.RefreshRawAsync(current.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await app.LoginRawAsync(app.OwnerEmail, app.OwnerPassword)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await app.LoginRawAsync(app.OwnerEmail, newPassword)).StatusCode.Should().Be(HttpStatusCode.OK);

        await using var verify = app.Db();
        (await verify.StepUpConfirmations.CountAsync(Ct)).Should().Be(0);
        (await verify.LoginAudit.CountAsync(a => a.Event == AuditEvents.PasswordChanged, Ct)).Should().Be(1);
        (await verify.LoginAudit.Where(a => a.Event == AuditEvents.PasswordChanged)
            .Select(a => a.Detail).SingleAsync(Ct)).Should().BeNull();
        app.Logs.Lines.Should().NotContain(line => line.Contains(app.OwnerPassword, StringComparison.Ordinal));
        app.Logs.Lines.Should().NotContain(line => line.Contains(newPassword, StringComparison.Ordinal));
    }

    [Fact]
    public async Task WrongCurrentPasswordIsRateCounted_AndDoesNotChangeCredentials()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var current = await app.LoginAsync();
        var newPassword = IdentityApp.NewPassword();

        using var wrong = await ChangeAsync(app, current.AccessToken, "senha-errada-123", newPassword);
        wrong.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await IdentityApp.JsonAsync(wrong)).GetProperty("type").GetString().Should().EndWith("invalid-password");
        (await app.LoginRawAsync(app.OwnerEmail, newPassword)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await app.LoginRawAsync(app.OwnerEmail, app.OwnerPassword)).StatusCode.Should().Be(HttpStatusCode.OK);

        await using var db = app.Db();
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.PasswordChangeFailed, Ct)).Should().Be(1);
        (await db.LoginAudit.CountAsync(a => a.Event == AuditEvents.PasswordChanged, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task GuestCanChangeOnlyItsOwnPassword_AndMalformedInputDoesNotConsumeTheCurrentOne()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        var next = IdentityApp.NewPassword();

        using var shortPassword = await ChangeAsync(app, guest.Login.AccessToken, guest.Password, "curta");
        shortPassword.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var samePassword = await ChangeAsync(app, guest.Login.AccessToken, guest.Password, guest.Password);
        samePassword.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var changed = await ChangeAsync(app, guest.Login.AccessToken, guest.Password, next);
        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await app.LoginRawAsync(guest.Email, guest.Password)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await app.LoginRawAsync(guest.Email, next)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await app.LoginRawAsync(app.OwnerEmail, app.OwnerPassword)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    private readonly string _key = IdentityApp.NewKey();

    /// <summary>An account with the authenticator on, its open session and what its person holds.</summary>
    private sealed record Person(
        Guid Id, string Email, string Password, string Token, string RefreshSecret, byte[] Secret, IReadOnlyList<string> Codes);

    private Task<IdentityApp> StartWithTotpAsync() => IdentityApp.StartAsync(postgres, new IdentityAppOptions
    {
        Extra = new Dictionary<string, string?> { ["Modules:Identity:TotpKey"] = _key },
    });

    /// <param name="sealedWith">The key that sealed the secret; by default, the one the server has.</param>
    private async Task<Person> PersonWithFactorAsync(IdentityApp app, string? sealedWith = null)
    {
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        var now = app.Time.GetUtcNow();
        var secret = TotpCodes.NewSecret();
        var protector = new TotpSecretProtector(Convert.FromBase64String(sealedWith ?? _key));
        var factor = TotpFactor.Pending(guest.UserId, protector.Protect(guest.UserId, secret), now);
        factor.Activate(-1, now);
        var codes = new List<string>();
        await using var db = app.Db();
        db.TotpFactors.Add(factor);
        for (var i = 0; i < 3; i++)
        {
            var (value, hash) = RecoveryCodes.Generate();
            codes.Add(value);
            db.AccountRecoveryCodes.Add(AccountRecoveryCode.Create(guest.UserId, hash, now));
        }

        await db.SaveChangesAsync(Ct);
        return new Person(guest.UserId, guest.Email, guest.Password, guest.Login.AccessToken,
            guest.Login.RefreshSecret, secret, codes);
    }

    private static string CodeNow(IdentityApp app, Person person) =>
        TotpCodes.AtStep(person.Secret, app.Time.GetUtcNow().ToUnixTimeSeconds() / 30);

    /// <summary>Six digits that match no step the server would accept now.</summary>
    private static string WrongCode(IdentityApp app, Person person)
    {
        var step = app.Time.GetUtcNow().ToUnixTimeSeconds() / 30;
        var near = Enumerable.Range(-3, 7).Select(d => TotpCodes.AtStep(person.Secret, step + d)).ToHashSet();
        return Enumerable.Range(0, 10).Select(d => new string((char)('0' + d), 6)).First(c => !near.Contains(c));
    }

    private static Task<HttpResponseMessage> ChangeWithCodeAsync(
        IdentityApp app, Person person, string current, string next, string? totpCode = null, string? recoveryCode = null) =>
        app.SendAsync(HttpMethod.Post, Route,
            new { currentPassword = current, newPassword = next, totpCode, recoveryCode }, bearer: person.Token);

    private static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string kind)
    {
        response.StatusCode.Should().Be(status);
        (await IdentityApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/" + kind);
    }

    /// <summary>
    /// The stored password still is the given one. Read from the database: signing in would spend a code or count a failure.
    /// </summary>
    private static async Task AssertPasswordAsync(IdentityApp app, Person person, string password, int failures)
    {
        await using var db = app.Db();
        var user = await db.Users.AsNoTracking().SingleAsync(u => u.Id == person.Id, Ct);
        new PasswordService().Verify(user, password).Should().NotBe(PasswordCheck.Failed);
        user.FailedLoginCount.Should().Be(failures);
    }

    private static async Task<int> UnusedCodesAsync(IdentityApp app, Person person)
    {
        await using var db = app.Db();
        return await db.AccountRecoveryCodes.CountAsync(c => c.UserId == person.Id && c.UsedAt == null, Ct);
    }

    [Fact]
    public async Task WithAnActiveFactor_NoCodeAsksForOne_AndTheOldPasswordStays()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);

        using var asked = await ChangeWithCodeAsync(app, person, person.Password, IdentityApp.NewPassword());

        await AssertProblemAsync(asked, HttpStatusCode.PreconditionRequired, "second-factor-required");
        await AssertPasswordAsync(app, person, person.Password, failures: 0);
        (await app.RefreshRawAsync(person.RefreshSecret)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task WithAnActiveFactor_AWrongCurrentPasswordIsAnsweredBeforeTheCode()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);

        using var refused = await ChangeWithCodeAsync(
            app, person, "senha-errada-123", IdentityApp.NewPassword(), recoveryCode: person.Codes[0]);

        await AssertProblemAsync(refused, HttpStatusCode.Forbidden, "invalid-password");
        (await UnusedCodesAsync(app, person)).Should().Be(3);
    }

    [Fact]
    public async Task TheAppCode_ChangesThePassword_AndKeepsOnlyTheCurrentSession()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);
        using var otherLogin = await app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/login",
            new { email = person.Email, password = person.Password, recoveryCode = person.Codes[0] });
        otherLogin.StatusCode.Should().Be(HttpStatusCode.OK);
        var next = IdentityApp.NewPassword();

        using var changed = await ChangeWithCodeAsync(app, person, person.Password, next, totpCode: CodeNow(app, person));

        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await AssertPasswordAsync(app, person, next, failures: 0);
        var current = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(person.Token).GetClaim("sid").Value);
        await using var db = app.Db();
        var open = await db.RefreshTokens.Where(t => t.UserId == person.Id && t.RevokedAt == null)
            .Select(t => t.FamilyId).Distinct().ToListAsync(Ct);
        open.Should().Equal(current);
        (await db.RefreshTokens.CountAsync(
            t => t.UserId == person.Id && t.RevokedReason == RevokeReasons.PasswordChanged, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task AWrongCode_IsRefusedAsInSignIn_AndCountsTowardsTheLockout()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);

        using var refused = await ChangeWithCodeAsync(
            app, person, person.Password, IdentityApp.NewPassword(), totpCode: WrongCode(app, person));

        await AssertProblemAsync(refused, HttpStatusCode.Unauthorized, "second-factor-invalid");
        await AssertPasswordAsync(app, person, person.Password, failures: 1);
        await using var db = app.Db();
        (await db.LoginAudit.Where(a => a.UserId == person.Id && a.Event == AuditEvents.PasswordChangeFailed)
            .Select(a => a.Detail).SingleAsync(Ct)).Should().Be("second-factor");
    }

    [Fact]
    public async Task AnAppCode_WorksForOneChangeOnly()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);
        var code = CodeNow(app, person);
        var next = IdentityApp.NewPassword();
        using var changed = await ChangeWithCodeAsync(app, person, person.Password, next, totpCode: code);
        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);

        using var again = await ChangeWithCodeAsync(app, person, next, IdentityApp.NewPassword(), totpCode: code);

        await AssertProblemAsync(again, HttpStatusCode.Unauthorized, "second-factor-invalid");
        await AssertPasswordAsync(app, person, next, failures: 1);
    }

    [Fact]
    public async Task ARecoveryCode_WorksForOneChangeOnly()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);
        var next = IdentityApp.NewPassword();
        using var changed = await ChangeWithCodeAsync(app, person, person.Password, next, recoveryCode: person.Codes[0]);
        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await UnusedCodesAsync(app, person)).Should().Be(2);

        using var again = await ChangeWithCodeAsync(
            app, person, next, IdentityApp.NewPassword(), recoveryCode: person.Codes[0]);

        await AssertProblemAsync(again, HttpStatusCode.Unauthorized, "second-factor-invalid");
        await AssertPasswordAsync(app, person, next, failures: 1);
        (await UnusedCodesAsync(app, person)).Should().Be(2);
    }

    [Fact]
    public async Task ARefusedNewPassword_KeepsTheCodeForTheNextTry()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app);
        var code = CodeNow(app, person);

        using var same = await ChangeWithCodeAsync(app, person, person.Password, person.Password, totpCode: code);
        same.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var tooShort = await ChangeWithCodeAsync(app, person, person.Password, "curta", totpCode: code);
        tooShort.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var sameWithRecovery = await ChangeWithCodeAsync(
            app, person, person.Password, person.Password, recoveryCode: person.Codes[0]);
        sameWithRecovery.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        await using (var db = app.Db())
        {
            (await db.TotpFactors.Where(f => f.UserId == person.Id).Select(f => f.LastAcceptedStep).SingleAsync(Ct))
                .Should().Be(-1);
        }

        (await UnusedCodesAsync(app, person)).Should().Be(3);
        using var changed = await ChangeWithCodeAsync(
            app, person, person.Password, IdentityApp.NewPassword(), totpCode: code);
        changed.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task AFactorThatCannotBeChecked_AnswersUnavailable_AndCountsNoFailure()
    {
        await using var app = await StartWithTotpAsync();
        var person = await PersonWithFactorAsync(app, sealedWith: IdentityApp.NewKey());

        using var refused = await ChangeWithCodeAsync(
            app, person, person.Password, IdentityApp.NewPassword(), totpCode: CodeNow(app, person));

        refused.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        await AssertPasswordAsync(app, person, person.Password, failures: 0);
    }
}
