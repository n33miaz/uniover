using System.Net;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonApp;
using static UniOver.IntegrationTests.Devices.PrelogonAccess.PrelogonApprovalTests;

namespace UniOver.IntegrationTests.Devices.PrelogonAccess;

/// <summary>What ends with a connection to the sign-in screen, and how long an approved one keeps the PC busy (ADR 0046).</summary>
[Collection(PostgresGroup.Name)]
public sealed class PrelogonSessionEndTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("closed")]
    [InlineData("replaced")]
    [InlineData("expired")]
    public async Task AProofThatWaitsInTheQueue_IsDiscarded_WhenItsConnectionEnds(string ending)
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        var probe = ProbeSession.Ready(app);
        var opening = OpenAsync(app);
        probe.Answer(await probe.NextAsync(), "v=0 answer", [IdOf(seed)]);
        using var opened = await Within(opening);
        opened.StatusCode.Should().Be(HttpStatusCode.OK);
        var sessionId = (await DevicesApp.JsonAsync(opened)).GetProperty("sessionId").GetGuid();
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);

        probe.Hold();
        var approval = ApproveAsync(app, sessionId);
        await Task.WhenAny(probe.Queued, approval).WaitAsync(FakeAgent.Patience, Ct);
        switch (ending)
        {
            case "closed":
                probe.Report("closed");
                break;
            case "replaced":
                ProbeSession.Ready(app);
                break;
            default:
                app.App.Time.Advance(TimeSpan.FromSeconds(121));
                break;
        }

        probe.Release();
        using var response = await Within(approval);

        probe.Written.Should().Be(0, "the connection of the proof ended before its turn");
        if (ending == "expired")
        {
            // The wait for the PC also ended with the clock: which of the two is seen first does not matter.
            response.StatusCode.Should().BeOneOf(HttpStatusCode.Conflict, HttpStatusCode.GatewayTimeout);
        }
        else
        {
            response.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await TypeAsync(response)).Should().Be("prelogon-session-gone");
        }

        (await AuditAsync(app)).Should().BeEquivalentTo("pc_prelogon_approved", "pc_prelogon_failed");
    }

    [Fact]
    public async Task AnOfferThatWaitsInTheQueue_IsDiscarded_WhenItsConnectionEnds()
    {
        await using var app = await StartAsync(postgres, NewSeed());
        var probe = ProbeSession.Ready(app);
        probe.Hold();

        var opening = OpenAsync(app);
        await Task.WhenAny(probe.Queued, Task.Delay(FakeAgent.Patience, Ct));
        probe.Report("closed");
        probe.Release();
        using var response = await Within(opening);

        probe.Written.Should().Be(0);
        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
    }

    [Theory]
    [InlineData("closed")]
    [InlineData("expired")]
    public async Task AConnectionThatEndsRightAfterTheAnswer_GivesNoTokenAndNoSetup(string ending)
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        var probe = ProbeSession.Ready(app);
        var ended = false;

        var opening = OpenAsync(app);
        var offer = await probe.NextAsync();
        probe.Answer(offer, "v=0 answer", new KeyIdsReadWith(IdOf(seed), () =>
        {
            ended = true;
            if (ending == "closed")
            {
                probe.Report("closed");
            }
            else
            {
                app.App.Time.Advance(TimeSpan.FromSeconds(121));
            }
        }));
        using var response = await Within(opening);

        ended.Should().BeTrue();
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        var text = await response.Content.ReadAsStringAsync(Ct);
        text.Should().Contain("prelogon-session-gone").And.NotContain("v=0 answer")
            .And.NotContain(offer.GetProperty("body").GetProperty("token").GetString());
        (await AuditAsync(app)).Should().Equal("pc_prelogon_failed");
    }

    [Theory]
    [InlineData("ready")]
    [InlineData("closed")]
    [InlineData("replaced")]
    [InlineData("disconnected")]
    public async Task AnAcceptedProof_KeepsThePcBusy_UntilThePcReportsTheEndOrItsChannelGoes(string ending)
    {
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed);
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);
        await ApprovedAsync(app, service, sessionId);

        await IsBusyAsync(app);
        switch (ending)
        {
            case "ready":
                await PhoneLeavesAsync(app, service);
                break;
            case "closed":
                await service.SendStateAsync("closed", "signed_in");
                await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "somebody signed in");
                await service.SendStateAsync("ready");
                await TransportApp.WaitUntilAsync(() => AvailableAsync(app), "ready again");
                break;
            case "disconnected":
                await service.DisposeAsync();
                await TransportApp.WaitUntilAsync(async () => !await AvailableAsync(app), "its channel closed");
                break;
        }

        await using var next = ending is "replaced" or "disconnected" ? await ReadyAsync(app) : null;
        await SetUpAsync(app, next ?? service, seed);
    }

    [Fact]
    public async Task AnAcceptedProofWithoutAnyReport_KeepsThePcBusyOnlyForTheConfiguredTime()
    {
        new PrelogonAccessOptions().BusyAfterApprovalSeconds.Should().Be(900);
        var seed = NewSeed();
        await using var app = await StartAsync(postgres, seed, more: ("BusyAfterApprovalSeconds", "300"));
        await using var service = await ReadyAsync(app);
        var (sessionId, _, _) = await SetUpAsync(app, service, seed);
        await ConfirmAsync(app, await PasskeyAsync(app), sessionId);
        await ApprovedAsync(app, service, sessionId);

        app.App.Time.Advance(TimeSpan.FromSeconds(299));
        await IsBusyAsync(app);

        app.App.Time.Advance(TimeSpan.FromSeconds(2));
        var later = await app.App.LoginAsync();
        var opening = OpenAsync(app, bearer: later.AccessToken);
        await service.SendResultAsync(await service.ReceiveAsync("prelogon.offer.v1"), false, "failed");
        (await Within(opening)).StatusCode.Should().Be(HttpStatusCode.BadGateway, "the offer reached the PC");
    }

    private static async Task IsBusyAsync(TransportApp app)
    {
        var login = await app.App.LoginAsync();
        using var response = await Within(OpenAsync(app, bearer: login.AccessToken));
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TypeAsync(response)).Should().Be("prelogon-busy");
    }
}
