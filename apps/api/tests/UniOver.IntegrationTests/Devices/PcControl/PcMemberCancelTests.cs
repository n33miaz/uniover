using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>Who may cancel a shutdown of a shared PC: a member, only the one the same account asked for; the owner of the PC, any (ADR 0050).</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcMemberCancelTests(PostgresFixture postgres)
{
    /// <summary>The agent from before the cancellation carried the countdown: it cancels whatever is counting.</summary>
    private static readonly string[] _olderAgent = [.. PcSharingApp.Capabilities.Where(c => c != "pc.power.cancel.v1")];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Task<HttpResponseMessage> CancelRawAsync(TransportApp app, PcOwner owner, string bearer, Guid? countdownId = null) =>
        app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={owner.Pc.Id}", bearer, Cancel(countdownId));

    private static object Cancel(Guid? countdownId = null) =>
        countdownId is { } id ? new { action = "CANCEL_SHUTDOWN", countdownId = id } : new { action = "CANCEL_SHUTDOWN" };

    private static async Task<Guid> ShutDownAsync(TransportApp app, PcOwner owner, string bearer, bool scheduled = true)
    {
        object body = scheduled
            ? new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 }
            : new { action = "SHUTDOWN", confirm = true };
        var (command, status, _) = await app.RunAsync(owner.Agent, "power", body, bearer, owner.Pc.Id);
        status.Should().Be(HttpStatusCode.OK);
        return command.GetProperty("id").GetGuid();
    }

    private static async Task ShouldBeRefusedAsync(TransportApp app, PcOwner owner, string bearer, Guid? countdownId = null)
    {
        using var response = await CancelRawAsync(app, owner, bearer, countdownId);
        await response.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "pc-not-shared");
        await app.NothingReachedAsync(owner);
    }

    private static async Task ShouldCancelAsync(TransportApp app, PcOwner owner, string bearer, Guid? expected, Guid? countdownId = null)
    {
        var (command, status, _) = await app.RunAsync(owner.Agent, "power", Cancel(countdownId), bearer, owner.Pc.Id);
        var body = command.GetProperty("body");
        body.GetProperty("action").GetString().Should().Be("CANCEL_SHUTDOWN");
        (body.TryGetProperty("countdownId", out var sent) ? sent.GetGuid() : (Guid?)null).Should().Be(expected);
        status.Should().Be(HttpStatusCode.NoContent);
        (await app.StatusAsync(owner.Bearer)).GetProperty("schedule").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(true, true)]
    [InlineData(false, true)]
    public async Task AMemberWithoutTheCountdown_DoesNotCancelTheShutdownOfTheOwner(bool scheduled, bool olderAgent)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", olderAgent ? _olderAgent : []);
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var countdown = await ShutDownAsync(app, alice, alice.Bearer, scheduled);

        await ShouldBeRefusedAsync(app, alice, member.Login.AccessToken);

        if (scheduled)
        {
            (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        }
    }

    [Fact]
    public async Task AMember_DoesNotCancelTheShutdownOfAnotherAccount_EvenNamingIt()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var bruno = await app.PersonAsync("Bruno");
        var carla = await app.PersonAsync("Carla");
        await app.ShareAsync(alice, bruno.Login.AccessToken, "power");
        await app.ShareAsync(alice, carla.Login.AccessToken, "power");

        // The one of the member was replaced by the one of the other member, and then by the one of the owner.
        await ShutDownAsync(app, alice, bruno.Login.AccessToken);
        foreach (var bearer in new[] { carla.Login.AccessToken, alice.Bearer })
        {
            var countdown = await ShutDownAsync(app, alice, bearer);
            await ShouldBeRefusedAsync(app, alice, bruno.Login.AccessToken);
            await ShouldBeRefusedAsync(app, alice, bruno.Login.AccessToken, countdown);
            (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AMemberWithoutTheCountdown_CancelsTheOwnShutdown_WhichGoesNamed(bool scheduled)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var countdown = await ShutDownAsync(app, alice, member.Login.AccessToken, scheduled);

        await ShouldCancelAsync(app, alice, member.Login.AccessToken, countdown);

        // Nothing of this account counts any more.
        await ShouldBeRefusedAsync(app, alice, member.Login.AccessToken);
    }

    /// <summary>The body of an older agent is closed: the countdown is checked here and does not go.</summary>
    [Fact]
    public async Task AMember_CancelsTheOwnShutdown_OnAnOlderAgent()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", _olderAgent);
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        await ShutDownAsync(app, alice, member.Login.AccessToken);

        await ShouldCancelAsync(app, alice, member.Login.AccessToken, expected: null);
    }

    /// <summary>The PC did not answer in time, so the app has no countdown to name, and the PC may be counting.</summary>
    [Fact]
    public async Task AMember_CancelsTheOwnShutdownThatGotNoAnswer()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var asking = app.App.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", new { action = "SHUTDOWN", confirm = true },
            member.Login.AccessToken);
        var countdown = (await alice.Agent.NextAsync()).GetProperty("id").GetGuid();
        while (!asking.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.WhenAny(asking, Task.Delay(TimeSpan.FromMilliseconds(50), Ct));
        }

        using (var unanswered = await asking)
        {
            unanswered.StatusCode.Should().Be(HttpStatusCode.GatewayTimeout);
        }

        await ShouldCancelAsync(app, alice, member.Login.AccessToken, countdown);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheOwner_CancelsTheShutdownOfAMember(bool named)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var countdown = await ShutDownAsync(app, alice, member.Login.AccessToken);

        await ShouldCancelAsync(app, alice, alice.Bearer, named ? countdown : null, named ? countdown : null);
    }

    /// <summary>The app names a countdown that never existed to make the PC ask for the approval of the phone: the PC answers it.</summary>
    [Fact]
    public async Task ACountdownNobodyKnows_StillReachesThePc()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var unknown = Guid.NewGuid();

        var asking = CancelRawAsync(app, alice, member.Login.AccessToken, unknown);
        (await alice.Agent.AnswerAsync("power_countdown_gone")).GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(unknown);
        using var response = await asking;
        await response.ShouldBeProblemAsync(HttpStatusCode.Conflict, "pc-power-countdown-gone");
    }
}
