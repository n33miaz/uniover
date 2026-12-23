using System.Diagnostics;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity;

/// <summary>Ending the sessions of an account ends all of them, also while another request of that account is running.</summary>
[Collection(PostgresGroup.Name)]
public sealed class EndEverySessionTests(PostgresFixture postgres)
{
    private const string Change = "change-password";
    private const string Reset = "reset-password";
    private const string RecoveryCode = "recovery-code";
    private const string Pause = "pause";
    private const string Revoke = "revoke";

    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(Change)]
    [InlineData(Reset)]
    [InlineData(RecoveryCode)]
    [InlineData(Pause)]
    [InlineData(Revoke)]
    public async Task EndingSessions_DuringARefresh_EndsAllOfThem(string action)
    {
        await using var app = await StartAsync();
        var scene = await ArrangeAsync(app, action);
        await RotationHold.InstallAsync(app);

        var refresh = app.RefreshRawAsync(scene.Other.RefreshSecret);
        await RotationHold.WaitUntilPausedAsync(app);
        using var ended = await scene.EndSessionsAsync().WaitAsync(Limit, Ct);
        using var refreshed = await refresh.WaitAsync(Limit, Ct);

        refreshed.StatusCode.Should().Be(HttpStatusCode.OK, "the refresh came first");
        ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await LiveFamiliesAsync(app, scene.UserId)).Should().BeEquivalentTo(scene.Kept);
    }

    [Theory]
    [InlineData(Change)]
    [InlineData(Reset)]
    [InlineData(Pause)]
    [InlineData(Revoke)]
    public async Task EndingSessions_DuringALogin_EndsAllOfThem(string action)
    {
        await using var app = await StartAsync();
        var scene = await ArrangeAsync(app, action);

        // Reads of the audit table go on; the login waits there with its session written and not committed.
        await using var gate = app.Db();
        await using var transaction = await gate.Database.BeginTransactionAsync(Ct);
        await gate.Database.ExecuteSqlAsync($"LOCK TABLE identity.login_audit IN SHARE MODE", Ct);
        var login = app.LoginRawAsync(scene.Email, scene.Password);
        await WaitForWaitersAsync(app, 1);
        var ending = scene.EndSessionsAsync();
        await WaitForWaitersAsync(app, 2);

        await transaction.CommitAsync(Ct);
        using var loggedIn = await login.WaitAsync(Limit, Ct);
        using var ended = await ending.WaitAsync(Limit, Ct);

        loggedIn.StatusCode.Should().Be(HttpStatusCode.OK, "the login came first");
        ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await LiveFamiliesAsync(app, scene.UserId)).Should().BeEquivalentTo(scene.Kept);
    }

    [Theory]
    [InlineData("password")]
    [InlineData("paused")]
    [InlineData("disabled")]
    public async Task Login_WhenTheAccountChangesMeanwhile_AnswersLikeAWrongPassword(string change)
    {
        await using var app = await StartAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        using var wrong = await app.LoginRawAsync(guest.Email, IdentityApp.NewPassword());

        await using var other = app.Db();
        await using var transaction = await other.Database.BeginTransactionAsync(Ct);
        await other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.users WHERE id = {guest.UserId} FOR UPDATE", Ct);
        var login = app.LoginRawAsync(guest.Email, guest.Password);
        await WaitForWaitersAsync(app, 1);

        var now = app.Time.GetUtcNow();
        var hash = new PasswordService().Hash(IdentityApp.NewPassword());
        var account = other.Users.Where(u => u.Id == guest.UserId);
        _ = change switch
        {
            "password" => await account.ExecuteUpdateAsync(s => s.SetProperty(u => u.PasswordHash, hash), Ct),
            "paused" => await account.ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, now), Ct),
            _ => await account.ExecuteUpdateAsync(s => s.SetProperty(u => u.DisabledAt, now), Ct),
        };
        await other.RefreshTokens.Where(t => t.UserId == guest.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, now), Ct);
        await transaction.CommitAsync(Ct);

        using var answer = await login.WaitAsync(Limit, Ct);
        answer.StatusCode.Should().Be(wrong.StatusCode);
        (await IdentityApp.JsonAsync(answer)).GetProperty("type").GetString()
            .Should().Be((await IdentityApp.JsonAsync(wrong)).GetProperty("type").GetString());
        IdentityApp.Cookies(answer).Should().BeEmpty();
        (await LiveFamiliesAsync(app, guest.UserId)).Should().BeEmpty();
    }

    private sealed record Scene(
        Guid UserId, string Email, string Password, LoggedIn Other, IReadOnlyList<Guid> Kept, Func<Task<HttpResponseMessage>> EndSessionsAsync);

    private readonly string _totpKey = IdentityApp.NewKey();

    private Task<IdentityApp> StartAsync() => IdentityApp.StartAsync(postgres, new IdentityAppOptions
    {
        Extra = new Dictionary<string, string?> { ["Modules:Identity:TotpKey"] = _totpKey },
    });

    private async Task<Scene> ArrangeAsync(IdentityApp app, string action)
    {
        var current = await app.LoginAsync();
        if (action is Pause or Revoke)
        {
            var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
            return new Scene(guest.UserId, guest.Email, guest.Password, guest.Login, [], () => app.SendAsync(
                HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/{action}", bearer: current.AccessToken));
        }

        var other = await app.LoginAsync();
        var family = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(current.AccessToken).GetClaim("sid").Value);
        var newPassword = IdentityApp.NewPassword();
        await using var db = app.Db();
        var userId = (await db.Users.AsNoTracking().SingleAsync(Ct)).Id;
        var now = app.Time.GetUtcNow();
        Scene Of(IReadOnlyList<Guid> kept, Func<Task<HttpResponseMessage>> end) =>
            new(userId, app.OwnerEmail, app.OwnerPassword, other, kept, end);

        switch (action)
        {
            case Change:
                return Of([family], () => app.SendAsync(HttpMethod.Post, "/api/v1/identity/me/password",
                    new { currentPassword = app.OwnerPassword, newPassword }, bearer: current.AccessToken));

            case Reset:
                var (token, tokenHash) = SecretTokens.Generate();
                db.PasswordResetTokens.Add(PasswordResetToken.Create(userId, tokenHash, now));
                await db.SaveChangesAsync(Ct);
                return Of([], () => app.SendAsync(HttpMethod.Post, "/api/v1/identity/auth/password/reset",
                    new { token, newPassword }));

            case RecoveryCode:
                var (code, codeHash) = RecoveryCodes.Generate();
                var protector = new TotpSecretProtector(Convert.FromBase64String(_totpKey));
                var factor = TotpFactor.Pending(userId, protector.Protect(userId, TotpCodes.NewSecret()), now);
                factor.Activate(-1, now);
                db.TotpFactors.Add(factor);
                db.AccountRecoveryCodes.Add(AccountRecoveryCode.Create(userId, codeHash, now));
                db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                    userId, family, StepUpActions.PasswordRecovery, now, TimeSpan.FromMinutes(5)));
                await db.SaveChangesAsync(Ct);
                return Of([], () => app.SendAsync(HttpMethod.Post, "/api/v1/identity/me/password/recover-with-code",
                    new { recoveryCode = code, newPassword }, bearer: current.AccessToken));

            default:
                throw new ArgumentOutOfRangeException(nameof(action), action, null);
        }
    }

    private static async Task<List<Guid>> LiveFamiliesAsync(IdentityApp app, Guid userId)
    {
        await using var db = app.Db();
        return await db.RefreshTokens.Where(t => t.UserId == userId && t.RevokedAt == null)
            .Select(t => t.FamilyId).Distinct().ToListAsync(Ct);
    }

    /// <summary>Waits until <paramref name="count"/> connections to this test's database are waiting for a lock.</summary>
    private static async Task WaitForWaitersAsync(IdentityApp app, int count)
    {
        await using IdentityDbContext watch = app.Db();
        var elapsed = Stopwatch.StartNew();
        while (elapsed.Elapsed < Limit)
        {
            var waiting = await watch.Database.SqlQuery<int>(
                $"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                """).SingleAsync(Ct);
            if (waiting >= count)
            {
                return;
            }

            await Task.Delay(20, Ct);
        }

        throw new TimeoutException($"Fewer than {count} requests waited for a lock.");
    }
}
