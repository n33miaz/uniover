using System.Data.Common;
using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore.Diagnostics;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Devices.UnlockApproval;
using UniOver.IntegrationTests.Infrastructure;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonApp;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonChannelTests;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>The lock of the PC and the account that paired it: without one of them the whole access ends, not only a connection.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PrelogonAccessEndTests(PostgresFixture postgres)
{
    private const int Revoked = 4403;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("lock")]
    [InlineData("pause")]
    [InlineData("revoke")]
    public async Task TheEndOfTheLockOrOfTheAccount_ClosesTheChannel_AndInvalidatesBothCredentials(string ending)
    {
        await using var app = await StartAsync(postgres, NewSeed());
        var guest = await app.App.NewGuestAsync(["module:pc"]);
        await UnlockApprovalTests.SetOwnerAsync(app, guest.UserId);
        var inUse = await CredentialAsync(app);
        await using var service = await FakePrelogonService.ConnectAsync(app, inUse);
        await service.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app, guest.Login.AccessToken), "available");
        var pending = await NextCredentialAsync(app);

        if (ending == "lock")
        {
            await service.SendStateAsync("closed", "lock_invalid");
        }
        else
        {
            await EndAccountAsync(app, guest.UserId, ending);
        }

        (await service.WaitForCloseAsync()).Should().Be(Revoked);
        (await HandshakeAsync(app, "prelogon", inUse)).Should().Be(HttpStatusCode.Unauthorized);
        (await HandshakeAsync(app, "prelogon", pending)).Should().Be(HttpStatusCode.Unauthorized);

        if (ending != "lock")
        {
            (await IssueStatusAsync(app)).Should().Be(HttpStatusCode.Forbidden);
        }

        if (ending == "pause")
        {
            using var resumed = await app.App.SendAsync(
                HttpMethod.Post, $"/api/v1/identity/guests/{guest.UserId}/resume", bearer: app.Login.AccessToken);
            resumed.IsSuccessStatusCode.Should().BeTrue();
        }

        // Turned on again, it asks for a new credential; the ones from before stay out.
        if (ending is "lock" or "pause")
        {
            (await HandshakeAsync(app, "prelogon", await CredentialAsync(app))).Should().Be(HttpStatusCode.BadRequest, "valid, but without the upgrade");
            (await HandshakeAsync(app, "prelogon", inUse)).Should().Be(HttpStatusCode.Unauthorized);
        }
    }

    [Theory]
    [InlineData("off")]
    [InlineData("signed_in")]
    [InlineData("unknown")]
    [InlineData("unavailable")]
    public async Task AnyOtherReasonToBeClosed_KeepsTheChannelAndTheCredential(string reason)
    {
        await using var app = await StartAsync(postgres, NewSeed());
        var credential = await CredentialAsync(app);
        await using var service = await FakePrelogonService.ConnectAsync(app, credential);

        await service.SendStateAsync("closed", reason);
        await service.SendStateAsync("ready");

        await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "the channel is still open");
        (await HandshakeAsync(app, "prelogon", credential)).Should().Be(HttpStatusCode.BadRequest, "valid, but without the upgrade");
    }

    /// <summary>The opening already had its credential accepted by the database, and the access ends before it takes the place.</summary>
    [Theory]
    [InlineData("lock")]
    [InlineData("pause")]
    public async Task AnOpeningInProgress_DoesNotTakeThePlace_WhenTheAccessEnds(string ending)
    {
        var held = new HeldCredentialRead(2);
        await using var app = await StartAsync(postgres, NewSeed(), options: new DevicesAppOptions { CommandInterceptor = held });
        var guest = await app.App.NewGuestAsync(["module:pc"]);
        await UnlockApprovalTests.SetOwnerAsync(app, guest.UserId);
        var credential = await CredentialAsync(app);
        await using var installed = await FakePrelogonService.ConnectAsync(app, credential);
        await installed.SendStateAsync("ready");
        await TransportApp.WaitUntilAsync(() => AvailableAsync(app, guest.Login.AccessToken), "the credential is in use");

        held.Arm();
        var opening = FakePrelogonService.ConnectAsync(app, credential);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        if (ending == "lock")
        {
            await installed.SendStateAsync("closed", "lock_invalid");
        }
        else
        {
            await EndAccountAsync(app, guest.UserId, ending);
        }

        (await installed.WaitForCloseAsync()).Should().Be(Revoked);
        held.Release();
        await using var late = await opening;

        (await late.WaitForCloseAsync()).Should().Be(Revoked);
        (await HandshakeAsync(app, "prelogon", credential)).Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task ACredentialBeingIssued_IsNotDelivered_WhenTheAccountIsPaused()
    {
        var held = new HeldIssue();
        await using var app = await StartAsync(postgres, NewSeed(), options: new DevicesAppOptions { CommandInterceptor = held });
        var guest = await app.App.NewGuestAsync(["module:pc"]);
        await UnlockApprovalTests.SetOwnerAsync(app, guest.UserId);

        var issuing = IssueStatusAsync(app);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        await EndAccountAsync(app, guest.UserId, "pause");
        held.Release();

        (await issuing.WaitAsync(FakeAgent.Patience, Ct)).Should().Be(HttpStatusCode.Forbidden);
        await using var db = app.App.Db();
        var agent = await db.Agents.FindAsync([app.Agent.Id], Ct);
        agent!.PrelogonPendingHash.Should().BeNull();
    }

    private static async Task EndAccountAsync(TransportApp app, Guid guestId, string ending)
    {
        using var response = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/identity/guests/{guestId}/{ending}", bearer: app.Login.AccessToken);
        response.IsSuccessStatusCode.Should().BeTrue($"{ending}: {response.StatusCode}");
    }

    private static async Task<HttpStatusCode> IssueStatusAsync(TransportApp app)
    {
        using var response = await app.App.SendAsync(HttpMethod.Post, CredentialRoute, bearer: app.Agent.Token);
        return response.StatusCode;
    }

    /// <summary>Holds the write of a new credential right before it starts.</summary>
    private sealed class HeldIssue : DbCommandInterceptor
    {
        private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Reached => _reached.Task;

        public void Release() => _release.TrySetResult();

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            await HoldAsync(command);
            return result;
        }

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            await HoldAsync(command);
            return result;
        }

        private async Task HoldAsync(DbCommand command)
        {
            if (command.Parameters.Cast<DbParameter>().Any(p => p.Value is "prelogon_token_issued"))
            {
                _reached.TrySetResult();
                await _release.Task.WaitAsync(FakeAgent.Patience, Ct);
            }
        }
    }
}
