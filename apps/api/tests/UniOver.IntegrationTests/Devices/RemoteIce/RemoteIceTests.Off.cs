using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;

namespace UniOver.IntegrationTests.Devices.RemoteIce;

public sealed partial class RemoteIceTests
{
    // ---- off ----

    [Fact]
    public async Task WithoutAProviderKey_TheListIsEmpty_AndNothingIsAskedOrWritten()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("ApiToken", ""));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("iceServers").GetArrayLength().Should().Be(0);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Should().BeEmpty();
    }

    [Fact]
    public async Task WithTheSwitchOff_TheKeyIsRefusedAndAudited_AndTheDirectChannelStillOpens()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("Enabled", "false"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.ServiceUnavailable, "remote-ice-off");
        await OpenChannelAsync(app, agent, replacing: true);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_switched_off");
    }

    [Fact]
    public async Task WithTheSwitchOnButTheEstimateNotAccepted_NoKeyIsIssued_AndTheStartSaysWhy()
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, ("AcceptEstimatedCeiling", "false"));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        await ShouldRefuseAsync(response, HttpStatusCode.ServiceUnavailable, "remote-ice-off");
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Select(r => r.Event).Should().Equal("pc_remote_ice_switched_off");
        app.App.Logs.Lines.Should().ContainSingle(l => l.Contains("AcceptEstimatedCeiling", StringComparison.Ordinal))
            .Which.Should().NotContain(ProviderKeyId).And.NotContain(ProviderToken);
    }

    [Theory]
    [InlineData("ApiToken", "malformed-zeta\n")]
    [InlineData("ApiToken", "malformed-zeta-\u00e3")]
    [InlineData("KeyId", "malformed-zeta\n")]
    [InlineData("KeyId", "malformed-zeta-\u00e3")]
    public async Task AMalformedProviderKey_LeavesTheFeatureOff_AndNeverReachesTheLogs(string option, string value)
    {
        using var provider = new FakeProvider();
        await using var app = await StartAsync(provider, (option, value));
        await using var agent = await ConnectAsync(app);
        await PrepareAsync(app, agent);

        using var response = await AskAsync(app);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await DevicesApp.JsonAsync(response)).GetProperty("iceServers").GetArrayLength().Should().Be(0);
        provider.Requests.Should().BeEmpty();
        (await TrailAsync(app)).Should().BeEmpty();
        app.App.Logs.Lines.Should().ContainSingle(l => l.Contains($"RemoteIce:{option} ", StringComparison.Ordinal));
        (string.Join('\n', app.App.Logs.Lines) + string.Join('\n', app.App.Logs.Scopes)).Should().NotContain("malformed-zeta");
    }
}
