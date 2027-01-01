using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.PrelogonAccess;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

public sealed partial class RemoteIceTests
{
    // ---- keys no offer claimed ----

    [Fact]
    public async Task AskingAgain_CancelsTheKeyNoOfferClaimed_AndFreesItsPlace()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Concurrent", "1"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var first = await GrantAsync(app);

        var second = await GrantAsync(app);

        provider.Revoked.Should().Equal("user-zeta-1");
        (await TrailAsync(app)).Where(r => r.Event == PairingEvents.PcRemoteIceRevoked).Should().ContainSingle()
            .Which.PairingId.Should().Be(first);
        using var cancelled = await OfferAsync(app, grant: first);
        await ShouldRefuseAsync(cancelled, HttpStatusCode.Conflict, "remote-ice-grant");
        await OpenChannelAsync(app, agent, replacing: true, grant: second);
    }

    [Theory]
    [InlineData(UserAccessChangeKind.SessionEnded, null)]
    [InlineData(UserAccessChangeKind.SessionsEnded, null)]
    [InlineData(UserAccessChangeKind.AccountDisabled, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    public async Task WhenTheSessionOrThePermissionEnds_TheKeyNoOfferClaimedIsCancelled(UserAccessChangeKind kind, string? module)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await GrantAsync(app);

        await ChangeAccessAsync(app, kind, module);

        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Fact]
    public async Task ARequestAbandonedWhileTheProviderAnswers_StillKeepsTheKey_ToCancelIt()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var gate = provider.Gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var abandon = new CancellationTokenSource();
        var asking = app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/ice", bearer: app.Login.AccessToken, abandon: abandon.Token);
        await TransportApp.WaitUntilAsync(() => provider.Issues.Any(), "the provider is asked");

        await abandon.CancelAsync();
        provider.Gate = null;
        gate.SetResult();
        await FluentActions.Awaiting(() => asking).Should().ThrowAsync<OperationCanceledException>();

        // The key is held only after the provider answers: ask until the new request finds it.
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await GrantAsync(app);
                return provider.Revoked.Contains("user-zeta-1");
            },
            "the abandoned key is cancelled");
    }

    [Fact]
    public async Task ASessionThatEndsWhileTheProviderAnswers_GetsNoKey_AndItIsCancelled()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var gate = provider.Gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var asking = AskAsync(app);
        await TransportApp.WaitUntilAsync(() => provider.Issues.Any(), "the provider is asked");

        await ChangeAccessAsync(app, UserAccessChangeKind.SessionEnded);
        gate.SetResult();

        using var response = await asking;
        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-grant");
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    [Theory]
    [InlineData(UserAccessChangeKind.SessionEnded, null)]
    [InlineData(UserAccessChangeKind.ModuleRemoved, "module:pc")]
    public async Task AnAccessThatEndsDuringTheReservation_GetsNoKey_AndItIsCancelled(UserAccessChangeKind kind, string? module)
    {
        using var provider = new FakeProvider();
        var held = new PrelogonApprovalTests.HeldCommand(PairingEvents.PcRemoteIceIssued);
        await using var app = await StartAsync(provider, held);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        held.Arm();
        var asking = AskAsync(app);
        await held.Reached.WaitAsync(FakeAgent.Patience, Ct);
        await ChangeAccessAsync(app, kind, module);
        held.Release();

        using var response = await asking.WaitAsync(FakeAgent.Patience, Ct);
        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-grant");
        await WaitForRevokedAsync(app, 1);
        provider.Revoked.Should().Equal("user-zeta-1");
    }

    /// <summary>After the checks, but with no key held yet for the notice to find: only the database still tells it.</summary>
    [Fact]
    public async Task ASessionThatEndsRightBeforeTheReservation_ReservesNothing_AndTheProviderIsNotAsked()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        await GrantAsync(app);
        provider.Revoking = async () =>
        {
            await using var identity = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
            await identity.RefreshTokens.ExecuteUpdateAsync(s => s.SetProperty(t => t.RevokedAt, app.App.Time.GetUtcNow()), Ct);
            await ChangeAccessAsync(app, UserAccessChangeKind.SessionEnded);
        };

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.Forbidden, PcProblems.DirectForbiddenType);
        provider.Issues.Should().ContainSingle("only the first key was asked for");
        (await TrailAsync(app)).Select(r => r.Event).Should().BeEquivalentTo(
            "pc_remote_ice_issued", "pc_remote_ice_revoked", "pc_remote_ice_refused");
    }

    /// <summary>Tells the listeners, as Identity does, that the access of the account that asked changed.</summary>
    private static async Task ChangeAccessAsync(TransportApp app, UserAccessChangeKind kind, string? module = null)
    {
        var claims = new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken);
        var session = kind == UserAccessChangeKind.SessionEnded ? Guid.Parse(claims.GetClaim("sid").Value) : (Guid?)null;
        using var scope = app.App.Services.CreateScope();
        await scope.ServiceProvider.GetRequiredService<UserAccessNotifier>()
            .NotifyAsync(new UserAccessChange(Guid.Parse(claims.Subject), kind, session, module));
    }
}
