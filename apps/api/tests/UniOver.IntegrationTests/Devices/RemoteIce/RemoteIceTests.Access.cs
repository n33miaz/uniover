using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.RemoteIce;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

public sealed partial class RemoteIceTests
{
    // ---- who may ----

    [Theory]
    [InlineData("Enabled", "true")]
    [InlineData("Enabled", "false")]
    [InlineData("ApiToken", "")]
    public async Task AGuestWithOnlyTheTv_GetsTheSameRefusal_WithTheFeatureOnOrOff(string option, string value)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, (option, value));
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Bruno", OnlyTv);

        using var response = await AskAsync(app, guest.Login.AccessToken);

        await ShouldRefuseAsync(response, HttpStatusCode.Forbidden, PcProblems.DirectForbiddenType);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_refused");
    }

    [Fact]
    public async Task TheKeyWaitsForTheApprovedDevice_AndThenForThePasskey()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        using (var anonymous = await app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/ice"))
        {
            anonymous.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        }

        await using var agent = await ConnectAsync(app);
        using (var early = await AskAsync(app))
        {
            await ShouldRefuseAsync(early, HttpStatusCode.Conflict, "remote-ice-direct-first");
        }

        await OpenChannelAsync(app, agent);
        using (var withoutPasskey = await AskAsync(app))
        {
            withoutPasskey.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            (await withoutPasskey.Content.ReadAsStringAsync(Ct)).Should().Contain(RemoteIceHandler.StepUpAction);
        }

        provider.Requests.Should().BeEmpty("nothing is asked of the provider before every check");
        await ConfirmAsync(app);
        using var issued = await AskAsync(app);
        issued.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_refused", "pc_remote_ice_refused", "pc_remote_ice_issued");
    }

    [Theory]
    [InlineData("denied")]
    [InlineData("pending")]
    public async Task ADeviceThePcRefusesInAnOffer_LosesTheProof(string state)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var posting = app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/offer", new { sdp = FakeSdp }, app.Login.AccessToken);
        var offer = (await agent.ReceiveAsync())!.Value;
        await agent.SendTextAsync(agent.Envelope(
            "command.result.v1",
            new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = $"device_{state}", ["message"] = "no" } },
            offer.GetProperty("id").GetGuid()));
        using (var refusedOffer = await posting.WaitAsync(FakeAgent.Patience, Ct))
        {
            refusedOffer.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-direct-first");
        provider.Requests.Should().BeEmpty();
    }

    [Theory]
    [InlineData("denied")]
    [InlineData("pending")]
    public async Task ADeviceThePcStopsApproving_LosesTheProof_AndItDoesNotComeBackByItself(string state)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var device = Guid.Parse(new JsonWebTokenHandler().ReadJsonWebToken(app.Login.AccessToken).GetClaim("sid").Value).ToString("N");
        await agent.SendTextAsync(agent.Envelope(
            "pc.device.state.v1", new JsonObject { ["deviceId"] = device, ["state"] = state, ["at"] = "2026-12-30T14:00:00Z" }));
        var states = app.App.Services.GetRequiredService<PcDeviceStates>();
        await TransportApp.WaitUntilAsync(() => states.RefusalFor(app.Agent.Slug, device) is not null, "the notice of the PC");

        using (var refused = await AskAsync(app))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        app.App.Time.Advance(PcDeviceStates.Validity);
        using var later = await AskAsync(app);

        await ShouldRefuseAsync(later, HttpStatusCode.Conflict, "remote-ice-direct-first");
        provider.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task AnAgentThatDoesNotAskForTheApproval_ProvesNothing()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app, WithoutApproval);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.Conflict, "remote-ice-direct-first");
        provider.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task AnotherLoginAndAGuest_DoNotUseTheApprovalOfTheFirst()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider);
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);
        var another = await app.App.LoginAsync();
        var guest = await GuestSeed.CreateGuestAsync(app.App.Client, app.App.Database, app.App.Time.GetUtcNow(), "Bruno", OnlyPc);

        using var otherLogin = await AskAsync(app, another.AccessToken);
        using var otherAccount = await AskAsync(app, guest.Login.AccessToken);

        await ShouldRefuseAsync(otherLogin, HttpStatusCode.Conflict, "remote-ice-direct-first");
        otherAccount.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        provider.Requests.Should().BeEmpty();
    }
}
