using System.Diagnostics;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.IntegrationTests.Identity.QrLogin;

public sealed partial class QrLoginTests
{
    [Fact]
    public async Task ConfirmRacingAGuestPause_LeavesNoLiveSessionBehindThePause()
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        // The pause, mid-flight: the account row is updated and every session revoked, but nothing is committed yet
        // (the same steps PauseGuest runs inside its transaction).
        await using var pause = app.Db();
        await using var transaction = await pause.Database.BeginTransactionAsync(Ct);
        var pausePid = await BackendPidAsync(pause);
        var now = app.Time.GetUtcNow();
        await pause.Users.Where(u => u.Id == guest.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.PausedAt, now), Ct);
        await pause.RefreshTokens.Where(t => t.UserId == guest.UserId && t.RevokedAt == null).ExecuteUpdateAsync(
            s => s.SetProperty(t => t.RevokedAt, now).SetProperty(t => t.RevokedReason, RevokeReasons.GuestPaused), Ct);

        var confirm = ConfirmOutcomeAsync(app, secret);
        var confirmPid = await WaitUntilBlockedByAsync(app, pausePid, confirm);

        await transaction.CommitAsync(Ct);
        var result = await confirm.WaitAsync(RaceTimeout, Ct);

        result.Cookies.Should().Be(0, "a paused account receives no session");
        result.Status.Should().Be("denied");
        confirmPid.Should().NotBeNull("the confirmation has to wait for the pause that is already running");
        (await LiveSessionsAsync(app, guest.UserId))
            .Should().Be(0, "the pause ends every session, including one opened while it ran, so resuming does not bring it back");
    }

    [Theory]
    [InlineData("pause")]
    [InlineData("revoke")]
    public async Task GuestCutOffRacingAConfirm_WaitsForItAndEndsTheNewSession(string action)
    {
        await using var app = await IdentityApp.StartAsync(postgres, Options());
        var owner = await app.LoginAsync();
        var guest = await NewGuestAsync(app);
        var (code, secret, _) = await StartAsync(app);
        (await ApproveAsync(app, guest.Login.AccessToken, code)).Dispose();

        // Holding the QR request row parks the confirmation after its account check and before the session is written.
        await using var gate = app.Db();
        await using var transaction = await gate.Database.BeginTransactionAsync(Ct);
        var gatePid = await BackendPidAsync(gate);
        await gate.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.qr_login_requests FOR UPDATE", Ct);

        var confirm = ConfirmOutcomeAsync(app, secret);
        var confirmPid = await WaitUntilBlockedByAsync(app, gatePid, confirm);
        confirmPid.Should().NotBeNull("the confirmation has to be parked on its own request row");

        // The real endpoint. It must queue behind the confirmation instead of finishing before the session exists.
        var cutOff = app.SendAsync(HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/{action}", bearer: owner.AccessToken);
        var cutOffPid = await WaitUntilBlockedByAsync(app, confirmPid!.Value, cutOff);

        await transaction.CommitAsync(Ct);
        var result = await confirm.WaitAsync(RaceTimeout, Ct);
        using var response = await cutOff.WaitAsync(RaceTimeout, Ct);

        result.Status.Should().Be("approved", "the confirmation came first");
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await LiveSessionsAsync(app, guest.UserId)).Should().Be(0, "the session opened just before is ended too");
        cutOffPid.Should().NotBeNull("the account row makes it wait for the confirmation");
    }

    private static readonly TimeSpan RaceTimeout = TimeSpan.FromSeconds(30);

    private static async Task<(string? Status, int Cookies)> ConfirmOutcomeAsync(IdentityApp app, string secret)
    {
        using var response = await ConfirmRawAsync(app, secret);
        var body = await IdentityApp.JsonAsync(response);
        return (body.GetProperty("status").GetString(), IdentityApp.Cookies(response).Count);
    }

    private static async Task<int> LiveSessionsAsync(IdentityApp app, Guid userId)
    {
        await using var db = app.Db();
        return await db.RefreshTokens.CountAsync(t => t.UserId == userId && t.RevokedAt == null, Ct);
    }

    /// <summary>The server process behind this context; stable while its transaction is open.</summary>
    private static Task<int> BackendPidAsync(IdentityDbContext db) =>
        db.Database.SqlQuery<int>($"SELECT pg_backend_pid() AS \"Value\"").SingleAsync(Ct);

    /// <summary>
    /// Waits until a connection to this test's database is blocked by exactly <paramref name="blockerPid"/> and returns its
    /// process id, or null when <paramref name="request"/> finished without ever waiting. Locks held by anyone else do not
    /// count, and neither outcome within the limit fails the test.
    /// </summary>
    private static async Task<int?> WaitUntilBlockedByAsync(IdentityApp app, int blockerPid, Task request)
    {
        await using var watch = app.Db();
        var elapsed = Stopwatch.StartNew();
        while (elapsed.Elapsed < RaceTimeout)
        {
            var blocked = await watch.Database.SqlQuery<int>(
                $"""
                SELECT pid AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND {blockerPid} = ANY(pg_blocking_pids(pid))
                """).ToListAsync(Ct);
            if (blocked.Count > 0)
            {
                return blocked.Should().ContainSingle().Subject;
            }

            if (request.IsCompleted)
            {
                return null;
            }

            await Task.Delay(20, Ct);
        }

        throw new TimeoutException($"The request neither finished nor waited for process {blockerPid}.");
    }
}
