using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.QrLogin;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.QrLogin;

/// <summary>
/// The option of the account that takes the recent-session exemption away from the approval of a QR sign-in: off by default,
/// turned on without a proof, turned off only with the confirmation of the other security changes.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class QrApprovalCheckTests(PostgresFixture postgres)
{
    private const string PreferencesRoute = "/api/v1/identity/me/preferences";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> SetAsync(IdentityApp app, string? token, bool? alwaysConfirmQrLogin, string? password = null) =>
        app.SendAsync(HttpMethod.Patch, PreferencesRoute, new { alwaysConfirmQrLogin, password }, bearer: token);

    private static async Task TurnOnAsync(IdentityApp app, string token)
    {
        using var response = await SetAsync(app, token, true);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await IdentityApp.JsonAsync(response)).GetProperty("alwaysConfirmQrLogin").GetBoolean().Should().BeTrue();
    }

    private static async Task<bool> ReadAsync(IdentityApp app, string token)
    {
        using var response = await app.GetAsync(PreferencesRoute, bearer: token);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await IdentityApp.JsonAsync(response)).GetProperty("alwaysConfirmQrLogin").GetBoolean();
    }

    private static async Task<string> StartAsync(IdentityApp app)
    {
        using var response = await app.SendAsync(HttpMethod.Post, QrRoutes.Start);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await IdentityApp.JsonAsync(response)).GetProperty("code").GetString()!;
    }

    private static async Task<string?> VerificationAsync(IdentityApp app, string token, string code)
    {
        using var response = await app.SendAsync(HttpMethod.Post, QrRoutes.Info, new { code }, token);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await IdentityApp.JsonAsync(response)).GetProperty("verification").GetString();
    }

    private static Task<HttpResponseMessage> ApproveAsync(IdentityApp app, string token, string code, string? password = null) =>
        app.SendAsync(HttpMethod.Post, QrRoutes.Approve, new { code, password }, token);

    private static async Task<string?> KindAsync(HttpResponseMessage response) =>
        (await IdentityApp.JsonAsync(response)).GetProperty("type").GetString()!.Split('/')[^1];

    private async Task<(IdentityApp App, GuestSession Guest)> WithGuestAsync()
    {
        var app = await IdentityApp.StartAsync(postgres);
        return (app, await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow()));
    }

    [Fact]
    public async Task On_ARecentSession_AsksForThePassword_AndTheApprovalWithoutItIsRefused()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;
        await TurnOnAsync(app, guest.Login.AccessToken);
        var code = await StartAsync(app);

        (await VerificationAsync(app, guest.Login.AccessToken, code)).Should().Be("password");

        using var bare = await ApproveAsync(app, guest.Login.AccessToken, code);
        bare.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await KindAsync(bare)).Should().Be("qr-reauth-required");
        using var wrong = await ApproveAsync(app, guest.Login.AccessToken, code, IdentityApp.NewPassword());
        wrong.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        await using (var db = app.Db())
        {
            (await db.QrLoginRequests.SingleAsync(Ct)).ApprovedAt.Should().BeNull();
        }

        using var approved = await ApproveAsync(app, guest.Login.AccessToken, code, guest.Password);
        approved.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task Off_IsTheDefault_AndKeepsTheRecentSessionExemption()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;
        (await ReadAsync(app, guest.Login.AccessToken)).Should().BeFalse();

        // Saving the Home creates the row of the preferences: the option in it is still off.
        using var home = await app.SendAsync(
            HttpMethod.Put, PreferencesRoute, new { baseVersion = 0, home = (object?)null }, bearer: guest.Login.AccessToken);
        home.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(app, guest.Login.AccessToken)).Should().BeFalse();

        var code = await StartAsync(app);
        (await VerificationAsync(app, guest.Login.AccessToken, code)).Should().Be("none");
        using var approved = await ApproveAsync(app, guest.Login.AccessToken, code);
        approved.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task On_IsOfOneAccountOnly()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;
        var other = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        await TurnOnAsync(app, guest.Login.AccessToken);

        (await ReadAsync(app, other.Login.AccessToken)).Should().BeFalse();
        (await VerificationAsync(app, other.Login.AccessToken, await StartAsync(app))).Should().Be("none");
    }

    [Fact]
    public async Task TurningOff_WithoutThePassword_IsRefused_AndWithItBringsTheExemptionBack()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;
        var token = guest.Login.AccessToken;
        await TurnOnAsync(app, token);

        using var bare = await SetAsync(app, token, false);
        bare.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var wrong = await SetAsync(app, token, false, IdentityApp.NewPassword());
        wrong.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await KindAsync(wrong)).Should().Be("invalid-password");
        (await ReadAsync(app, token)).Should().BeTrue();

        using var off = await SetAsync(app, token, false, guest.Password);
        off.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(app, token)).Should().BeFalse();
        (await VerificationAsync(app, token, await StartAsync(app))).Should().Be("none");

        await using var db = app.Db();
        var events = await db.LoginAudit.Where(a => a.UserId == guest.UserId && a.Event.StartsWith("qr_approval_check_"))
            .OrderBy(a => a.Id).Select(a => a.Event).ToListAsync(Ct);
        events.Should().BeEquivalentTo(
            ["qr_approval_check_enabled", "qr_approval_check_change_failed", "qr_approval_check_disabled"]);
    }

    [Fact]
    public async Task TurningOff_WhileTheAccountIsLocked_IsRefusedEvenWithThePassword()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;
        await TurnOnAsync(app, guest.Login.AccessToken);
        await using (var db = app.Db())
        {
            await db.Users.Where(u => u.Id == guest.UserId)
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.LockoutUntil, app.Time.GetUtcNow().AddMinutes(1)), Ct);
        }

        using var locked = await SetAsync(app, guest.Login.AccessToken, false, guest.Password);
        locked.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        (await ReadAsync(app, guest.Login.AccessToken)).Should().BeTrue();
    }

    [Fact]
    public async Task TurningOff_TheOwner_AlsoConfirmsWithThePasskey()
    {
        await using var app = await IdentityApp.StartAsync(postgres);
        var owner = await app.LoginAsync();
        await TurnOnAsync(app, owner.AccessToken);

        using var refused = await SetAsync(app, owner.AccessToken, false, app.OwnerPassword);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var problem = await IdentityApp.JsonAsync(refused);
        problem.GetProperty("code").GetString().Should().Be("step_up_required");
        problem.GetProperty("action").GetString().Should().Be(StepUpActions.FactorManage);
        (await ReadAsync(app, owner.AccessToken)).Should().BeTrue();

        var session = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(owner.AccessToken).GetClaim("sid").Value);
        await using (var db = app.Db())
        {
            var id = (await db.Users.SingleAsync(u => u.Role == AccountRoles.Owner, Ct)).Id;
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                id, session, StepUpActions.FactorManage, app.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        using var off = await SetAsync(app, owner.AccessToken, false, app.OwnerPassword);
        off.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadAsync(app, owner.AccessToken)).Should().BeFalse();
    }

    [Fact]
    public async Task TurningOff_WhatIsAlreadyOff_AsksForNothing()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;

        using var off = await SetAsync(app, guest.Login.AccessToken, false);

        off.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        (await db.AccountPreferences.CountAsync(Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WithAPasskey_TheAnswerIsThePasskey_OnOrOff(bool on)
    {
        await using var app = await PasskeyApp.StartAsync(postgres);
        var guest = await GuestSeed.CreateGuestAsync(app.Client, app.Database, app.Time.GetUtcNow());
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterAsync(guest.Login, authenticator, password: guest.Password);
        if (on)
        {
            using var set = await CallAsync(app, HttpMethod.Patch, PreferencesRoute, guest, new { alwaysConfirmQrLogin = true });
            set.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var start = await CallAsync(app, HttpMethod.Post, QrRoutes.Start, guest, null);
        var code = (await IdentityApp.JsonAsync(start)).GetProperty("code").GetString();
        using var info = await CallAsync(app, HttpMethod.Post, QrRoutes.Info, guest, new { code });
        (await IdentityApp.JsonAsync(info)).GetProperty("verification").GetString().Should().Be("passkey");

        // The right password in the body is still not enough.
        using var refused = await CallAsync(app, HttpMethod.Post, QrRoutes.Approve, guest, new { code, password = guest.Password });
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    private static async Task<HttpResponseMessage> CallAsync(
        PasskeyApp app, HttpMethod method, string url, GuestSession guest, object? body)
    {
        using var request = new HttpRequestMessage(method, url);
        request.Headers.Add(IdentityApp.ClientHeader, "web");
        request.Headers.Authorization = new("Bearer", guest.Login.AccessToken);
        if (body is not null)
        {
            request.Content = new StringContent(JsonSerializer.Serialize(body), System.Text.Encoding.UTF8, "application/json");
        }

        return await app.Client.SendAsync(request, Ct);
    }

    [Fact]
    public async Task TheOptionAndTheHome_DoNotOverwriteEachOther()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;
        var token = guest.Login.AccessToken;
        await TurnOnAsync(app, token);

        // The account never saved a Home: the option does not count as one.
        using var read = await app.GetAsync(PreferencesRoute, bearer: token);
        var before = await IdentityApp.JsonAsync(read);
        before.GetProperty("version").GetInt32().Should().Be(0);
        before.GetProperty("updatedAt").ValueKind.Should().Be(JsonValueKind.Null);

        using var first = await app.SendAsync(
            HttpMethod.Put, PreferencesRoute, new { baseVersion = 0, home = new[] { new { id = "tv", enabled = true } } }, bearer: token);
        first.StatusCode.Should().Be(HttpStatusCode.OK);
        (await IdentityApp.JsonAsync(first)).GetProperty("version").GetInt32().Should().Be(1);
        (await ReadAsync(app, token)).Should().BeTrue();

        // Another device that had read version zero still loses.
        using var late = await app.SendAsync(
            HttpMethod.Put, PreferencesRoute, new { baseVersion = 0, home = (object?)null }, bearer: token);
        late.StatusCode.Should().Be(HttpStatusCode.Conflict);

        using var off = await SetAsync(app, token, false, guest.Password);
        off.StatusCode.Should().Be(HttpStatusCode.OK);
        using var after = await app.GetAsync(PreferencesRoute, bearer: token);
        var kept = await IdentityApp.JsonAsync(after);
        kept.GetProperty("version").GetInt32().Should().Be(1);
        kept.GetProperty("home")[0].GetProperty("id").GetString().Should().Be("tv");
    }

    [Fact]
    public async Task TurningOn_WhenTheHomeCreatesTheRowFirst_KeepsTheHome()
    {
        var (app, guest) = await WithGuestAsync();
        await using var disposal = app;
        var token = guest.Login.AccessToken;
        var session = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(token).GetClaim("sid").Value);

        // Held after the option found no row and before it writes one.
        var barrier = new CommandBarrier(sql => sql.Contains("INSERT INTO identity.account_preferences", StringComparison.Ordinal));
        await using var context = new IdentityDbContext(
            new DbContextOptionsBuilder<IdentityDbContext>(IdentityApp.ContextOptions(app.Database.RuntimeConnection))
                .AddInterceptors(barrier).Options);
        await using var scope = app.Services.CreateAsyncScope();
        var handler = ActivatorUtilities.CreateInstance<QrApprovalCheckHandler>(
            scope.ServiceProvider,
            context,
            new LoginAuditWriter(context, app.Time),
            new FailedLoginCounter(context));

        barrier.Arm();
        var turningOn = handler.SetAsync(guest.UserId, session, true, null, new ClientInfo(null, null), Ct);
        await barrier.Reached.WaitAsync(CommandBarrier.Ceiling, Ct);
        using var home = await app.SendAsync(
            HttpMethod.Put, PreferencesRoute, new { baseVersion = 0, home = new[] { new { id = "tv", enabled = true } } }, bearer: token)
            .WaitAsync(CommandBarrier.Ceiling, Ct);
        home.StatusCode.Should().Be(HttpStatusCode.OK);
        barrier.Release();

        (await turningOn).Status.Should().Be(QrApprovalCheckStatus.Saved);
        using var read = await app.GetAsync(PreferencesRoute, bearer: token);
        var kept = await IdentityApp.JsonAsync(read);
        kept.GetProperty("version").GetInt32().Should().Be(1);
        kept.GetProperty("home")[0].GetProperty("id").GetString().Should().Be("tv");
        kept.GetProperty("alwaysConfirmQrLogin").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task WithoutASessionOrWithoutTheValue_IsRefused()
    {
        var (app, guest) = await WithGuestAsync();
        await using var scope = app;

        using var read = await app.GetAsync(PreferencesRoute);
        read.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var write = await SetAsync(app, null, true);
        write.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var empty = await SetAsync(app, guest.Login.AccessToken, null);
        empty.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}
