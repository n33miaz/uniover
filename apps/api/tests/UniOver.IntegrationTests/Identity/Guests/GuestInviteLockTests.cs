using System.Diagnostics;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Identity.People;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Domain;

namespace UniOver.IntegrationTests.Identity.Guests;

/// <summary>The acceptance of an invite that has to wait for another transaction: what counts is the clock after the wait.</summary>
[Collection(PostgresGroup.Name)]
public sealed class GuestInviteLockTests(PostgresFixture postgres)
{
    private static readonly TimeSpan _limit = TimeSpan.FromSeconds(20);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("invite")]
    [InlineData("creator")]
    public async Task AnInviteThatExpiresDuringTheWait_CreatesNoAccount(string locked)
    {
        await using var app = await PeopleKit.StartAsync(postgres);
        var (inviteId, creatorId, token) = await InviteOfAnAdministratorAsync(app);
        await using var db = app.Db();
        var expiresAt = await db.GuestInvites.Where(i => i.Id == inviteId).Select(i => i.ExpiresAt).SingleAsync(Ct);
        var email = GuestSeed.NewEmail();

        using var response = await AcceptWhileLockedAsync(
            app, locked, inviteId, creatorId, token, email, expiresAt - app.Time.GetUtcNow());

        response.StatusCode.Should().Be(HttpStatusCode.Gone);
        (await db.Users.AnyAsync(u => u.Email == email, Ct)).Should().BeFalse();
        (await db.GuestInvites.Where(i => i.Id == inviteId).Select(i => i.UsedAt).SingleAsync(Ct)).Should().BeNull();
    }

    [Theory]
    [InlineData("invite")]
    [InlineData("creator")]
    public async Task AnAccountThatWaited_IsBornWhenTheInviteIsUsed(string locked)
    {
        await using var app = await PeopleKit.StartAsync(postgres);
        var (inviteId, creatorId, token) = await InviteOfAnAdministratorAsync(app);
        var email = GuestSeed.NewEmail();

        using var response = await AcceptWhileLockedAsync(
            app, locked, inviteId, creatorId, token, email, TimeSpan.FromMinutes(1));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        var invite = await db.GuestInvites.SingleAsync(i => i.Id == inviteId, Ct);
        var account = await db.Users.SingleAsync(u => u.Email == email, Ct);
        invite.UsedAt.Should().Be(app.Time.GetUtcNow(), "the clock is read after the wait");
        invite.UsedBy.Should().Be(account.Id);
        account.CreatedAt.Should().Be(invite.UsedAt!.Value);
    }

    private static async Task<(Guid InviteId, Guid CreatorId, string Token)> InviteOfAnAdministratorAsync(IdentityApp app)
    {
        var owner = await app.LoginAsync();
        var manager = await PeopleKit.ManagerAsync(app, owner, "Alice", AccessPermissions.TvModule);
        var (inviteId, token) = await GuestSeed.InsertInviteAsync(
            app.Database, app.Time.GetUtcNow(), permissions: [AccessPermissions.TvModule], createdBy: manager.UserId);
        return (inviteId, manager.UserId, token);
    }

    /// <summary>Accepts the invite while another transaction holds one of the rows it needs for <paramref name="held"/>.</summary>
    private static async Task<HttpResponseMessage> AcceptWhileLockedAsync(
        IdentityApp app, string locked, Guid inviteId, Guid creatorId, string token, string email, TimeSpan held)
    {
        await using var other = app.Db();
        await using var transaction = await other.Database.BeginTransactionAsync(Ct);
        await (locked == "invite"
            ? other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.guest_invites WHERE id = {inviteId} FOR UPDATE", Ct)
            : other.Database.ExecuteSqlAsync($"SELECT 1 FROM identity.users WHERE id = {creatorId} FOR UPDATE", Ct));
        var accepting = GuestSeed.AcceptAsync(app.Client, token, email, GuestSeed.NewPassword());
        await WaitForTheLockAsync(app, accepting);
        app.Time.Jump(held);
        await transaction.CommitAsync(Ct);
        return await accepting.WaitAsync(_limit, Ct);
    }

    private static async Task WaitForTheLockAsync(IdentityApp app, Task request)
    {
        await using var watch = app.Db();
        var elapsed = Stopwatch.StartNew();
        while (elapsed.Elapsed < _limit)
        {
            request.IsCompleted.Should().BeFalse("the request has to wait for the row");
            if (await watch.Database.SqlQuery<int>(
                $"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                """).SingleAsync(Ct) > 0)
            {
                return;
            }

            await Task.Delay(20, Ct);
        }

        throw new TimeoutException("The request never waited for the row.");
    }
}
