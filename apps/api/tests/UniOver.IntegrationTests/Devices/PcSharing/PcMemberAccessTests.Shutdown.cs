using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.PcSharing;

public sealed partial class PcMemberAccessTests
{
    [Theory]
    [InlineData("remove")]
    [InlineData("leave")]
    [InlineData("narrow")]
    [InlineData("pause")]
    [InlineData("revoke")]
    [InlineData("module")]
    [InlineData("pc")]
    [InlineData("time")]
    public async Task WhenTheAccessEnds_TheShutdownTheMemberLeftCountingIsCancelled(string how)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);

        var ending = EndAsync(app, alice, member, how);
        var cancel = await alice.Agent.AnswerAsync();
        using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);

        ended.IsSuccessStatusCode.Should().BeTrue();
        ShouldCancel(cancel, countdown, device);
        await using var db = app.App.Db();
        // The limits of use end what is open out of the request that changed them.
        await TransportApp.WaitUntilAsync(async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct), "cancelamento");
        var line = await db.PairingAudit.SingleAsync(a => a.Event == "pc_shutdown_cancelled", Ct);
        (line.AgentId, line.UserId, line.SubjectUserId).Should().Be((alice.Pc.Id, null, member.UserId));
        if (how != "pc")
        {
            (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").ValueKind.Should().Be(JsonValueKind.Null);
            await app.NothingReachedAsync(alice);
        }
    }

    [Fact]
    public async Task AnAccessThatKeepsThePower_AndTheShutdownOfTheOwner_AreLeftAlone()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "screen", "power");
        await ScheduleAsync(app, alice, member.Login.AccessToken);
        using (var narrowed = await app.SendAsync(
            HttpMethod.Put, PcSharingApp.PcUrl(alice.Pc.Id, $"members/{member.UserId}"), alice.Bearer, PcSharingApp.Scopes("power")))
        {
            narrowed.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await app.NothingReachedAsync(alice);
        var (ofTheOwner, _) = await ScheduleAsync(app, alice, alice.Bearer);

        // The one of the member was replaced: asking the PC to cancel it does not touch the one of the owner.
        var ending = EndAsync(app, alice, member, "remove");
        (await alice.Agent.AnswerAsync("power_countdown_gone")).GetProperty("body").GetProperty("countdownId").GetGuid().Should().NotBe(ofTheOwner);
        using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);
        (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").GetProperty("countdownId").GetGuid().Should().Be(ofTheOwner);
        await using var db = app.App.Db();
        (await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task APcThatWasOffWhenTheAccessEnded_IsToldToCancelWhenItReportsTheShutdown()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);
        await alice.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(alice.Pc.Slug)?.Connected == false, "queda registrada");
        using (var ended = await EndAsync(app, alice, member, "remove"))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await using var back = await app.ConnectAsync(alice.Pc);
        await TellAsync("scheduled");
        ShouldCancel(await back.NextAsync(), countdown, device);
        await TellAsync("unscheduled");

        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(
            async () => await db.PairingAudit.AnyAsync(a => a.Event == "pc_shutdown_cancelled" && a.SubjectUserId == member.UserId, Ct), "cancelamento");

        // Forgotten: another message about it is not answered with one more cancellation.
        await TellAsync("scheduled");
        await app.NothingReachedAsync(alice with { Agent = back });

        Task TellAsync(string outcome) => back.SendTextAsync(OutcomeOf(app, back, countdown, outcome));
    }

    /// <summary>The access ended with the PC off and came back before the PC did: the shutdown from before is still to be cancelled.</summary>
    [Fact]
    public async Task AnAccessGivenBackBeforeThePcReturns_StillCancelsTheShutdownFromBefore()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);
        await alice.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(alice.Pc.Slug)?.Connected == false, "queda registrada");
        using (var ended = await PassTimeAsync(app, EndAsync(app, alice, member, "remove")))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        // A link only brings back who was removed when it is newer than the removal.
        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        await app.ShareAsync(alice, member.Login.AccessToken, "power");

        await using var back = await app.ConnectAsync(alice.Pc);
        await back.SendTextAsync(OutcomeOf(app, back, countdown, "scheduled"));
        ShouldCancel(await back.NextAsync(), countdown, device);
        await back.SendTextAsync(OutcomeOf(app, back, countdown, "unscheduled"));
        await using var db = app.App.Db();
        await TransportApp.WaitUntilAsync(async () => !await db.PcMemberShutdowns.AnyAsync(Ct), "cancelamento");

        // What the account asks for with the access it has now is left alone.
        var online = alice with { Agent = back };
        var (latest, _) = await ScheduleAsync(app, online, member.Login.AccessToken);
        await back.SendTextAsync(OutcomeOf(app, back, latest, "scheduled"));
        await app.NothingReachedAsync(online);
    }

    /// <summary>The PC gets the cancellation before the shutdown and says that nothing counts: the shutdown that arrives next is cancelled.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AShutdownStillOnItsWay_IsCancelledOnceThePcTakesIt(bool givenBack)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var asking = app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", member.Login.AccessToken,
            new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 });
        var command = await alice.Agent.NextAsync();
        var countdown = command.GetProperty("id").GetGuid();
        var device = command.GetProperty("deviceId").GetString();

        var ending = EndAsync(app, alice, member, "remove");
        ShouldCancel(await alice.Agent.AnswerAsync("power_countdown_gone"), countdown, device);
        using (var ended = await ending.WaitAsync(FakeAgent.Patience, Ct))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        if (givenBack)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await app.ShareAsync(alice, member.Login.AccessToken, "power");
        }

        await alice.Agent.SendTextAsync(alice.Agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, countdown));
        ShouldCancel(await alice.Agent.AnswerAsync(), countdown, device);
        using var asked = await asking.WaitAsync(FakeAgent.Patience, Ct);

        asked.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.App.Db();
        (await db.PcMemberShutdowns.AnyAsync(Ct)).Should().BeFalse("the PC confirmed the cancellation");
        (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().Be(1);
        (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").ValueKind.Should().Be(JsonValueKind.Null, "nothing counts there any more");
        await app.NothingReachedAsync(alice);
    }

    /// <summary>A second request that fails leaves the first one counting in the PC, and the API may not know which of them runs there.</summary>
    [Theory]
    [InlineData("refused", true)]
    [InlineData("refused", false)]
    [InlineData("silent", true)]
    [InlineData("silent", false)]
    [InlineData("lost", false)]
    public async Task ASecondShutdownThatFails_DoesNotHideTheOneThatCounts_WhenTheAccessEnds(string how, bool online)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (first, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);
        var second = await FailASecondAsync();
        Guid[] mayCount = how == "refused" ? [first] : [first, second];

        if (online)
        {
            var ending = EndAsync(app, alice, member, "remove");
            await ShouldCancelEachAsync(alice.Agent, mayCount, answer: true);
            using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
            await using var db = app.App.Db();
            (await db.PairingAudit.CountAsync(a => a.Event == "pc_shutdown_cancelled", Ct)).Should().Be(1, "only one was counting");
            await app.NothingReachedAsync(alice);
            return;
        }

        await alice.Agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(alice.Pc.Slug)?.Connected == false, "queda registrada");
        using (var ended = await PassTimeAsync(app, EndAsync(app, alice, member, "remove")))
        {
            ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await using var back = await app.ConnectAsync(alice.Pc);
        foreach (var countdown in mayCount)
        {
            await back.SendTextAsync(OutcomeOf(app, back, countdown, "scheduled"));
            await ShouldCancelEachAsync(back, [countdown], answer: false);
        }

        async Task<Guid> FailASecondAsync()
        {
            var asking = app.SendAsync(
                HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", member.Login.AccessToken,
                new { action = "SHUTDOWN", confirm = true, delaySeconds = 7200 });
            var command = how == "refused" ? await alice.Agent.AnswerAsync("device_pending") : await alice.Agent.NextAsync();
            if (how == "lost")
            {
                await alice.Agent.DisposeAsync();
            }

            using var failed = await PassTimeAsync(app, asking);
            failed.IsSuccessStatusCode.Should().BeFalse();
            return command.GetProperty("id").GetGuid();
        }

        async Task ShouldCancelEachAsync(FakeAgent agent, Guid[] countdowns, bool answer)
        {
            var cancelled = new List<Guid>();
            while (cancelled.Count < countdowns.Length)
            {
                var command = await agent.NextAsync();
                var countdown = command.GetProperty("body").GetProperty("countdownId").GetGuid();
                ShouldCancel(command, countdown, device);
                cancelled.Add(countdown);
                if (answer)
                {
                    var result = countdown == first
                        ? new JsonObject { ["ok"] = true }
                        : new JsonObject { ["ok"] = false, ["error"] = new JsonObject { ["code"] = "power_countdown_gone", ["message"] = "sem contagem" } };
                    await agent.SendTextAsync(agent.Envelope("command.result.v1", result, command.GetProperty("id").GetGuid()));
                }
            }

            cancelled.Should().BeEquivalentTo(countdowns);
        }
    }

    [Fact]
    public async Task AShutdownThatThePcTook_ReplacesTheOneBefore_AndOnlyItIsCancelled()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        await ScheduleAsync(app, alice, member.Login.AccessToken);
        await using (var db = app.App.Db())
        {
            // Only the request gets older: with the clock moved, the simulated PC would be taken as not answering.
            var before = app.App.Time.GetUtcNow().AddMinutes(-2);
            (await db.PcMemberShutdowns.ExecuteUpdateAsync(set => set.SetProperty(s => s.AskedAt, before), Ct)).Should().Be(1);
        }

        var (last, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);

        var ending = EndAsync(app, alice, member, "remove");
        ShouldCancel(await alice.Agent.AnswerAsync(), last, device);
        using var ended = await ending.WaitAsync(FakeAgent.Patience, Ct);

        ended.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await app.NothingReachedAsync(alice);
    }

    /// <summary>The list of PCs is kept for a few seconds: another instance may have removed the member meanwhile.</summary>
    [Fact]
    public async Task AShutdownThatCannotBeWritten_IsNotSent()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        await app.StatusAsync(member.Login.AccessToken, alice.Pc.Id);
        await using (var db = app.App.Db())
        {
            var now = app.App.Time.GetUtcNow();
            (await db.PcMembers.ExecuteUpdateAsync(set => set.SetProperty(m => m.RemovedAt, now), Ct)).Should().Be(1);
        }

        using var refused = await app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/power?pcId={alice.Pc.Id}", member.Login.AccessToken,
            new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 });

        await refused.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "pc-not-shared");
        await app.NothingReachedAsync(alice);
    }

    /// <summary>The clock moves until the request ends: what it waits for in the PC never comes.</summary>
    private static async Task<HttpResponseMessage> PassTimeAsync(TransportApp app, Task<HttpResponseMessage> request)
    {
        while (!request.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.WhenAny(request, Task.Delay(TimeSpan.FromMilliseconds(50), Ct));
        }

        return await request;
    }

    private static string OutcomeOf(TransportApp app, FakeAgent agent, Guid countdown, string outcome) =>
        agent.Envelope("pc.power.outcome.v1", new JsonObject
        {
            ["countdownId"] = countdown,
            ["action"] = "SHUTDOWN",
            ["outcome"] = outcome,
            ["at"] = app.App.Time.GetUtcNow().AddHours(1).UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture),
        });

    internal static async Task<(Guid Countdown, string? Device)> ScheduleAsync(TransportApp app, PcOwner owner, string bearer)
    {
        var (command, status, body) = await app.RunAsync(
            owner.Agent, "power", new { action = "SHUTDOWN", confirm = true, delaySeconds = 3600 }, bearer, owner.Pc.Id);
        status.Should().Be(HttpStatusCode.OK);
        body!.Value.GetProperty("countdownId").GetGuid().Should().Be(command.GetProperty("id").GetGuid());
        return (command.GetProperty("id").GetGuid(), command.GetProperty("deviceId").GetString());
    }

    private static void ShouldCancel(JsonElement command, Guid countdown, string? device)
    {
        TypeOf(command).Should().Be("pc.power.v1");
        command.GetProperty("body").GetProperty("action").GetString().Should().Be("CANCEL_SHUTDOWN");
        command.GetProperty("body").GetProperty("countdownId").GetGuid().Should().Be(countdown);
        command.GetProperty("deviceId").GetString().Should().Be(device).And.NotBeNull("the PC only listens to the device that asked");
    }

    [Fact]
    public async Task APcThatDoesNotAnswerTheCancel_IsShownToTheOwnerAsWaiting_AndIsToldAgain()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        await app.ShareAsync(alice, member.Login.AccessToken, "power");
        var (countdown, device) = await ScheduleAsync(app, alice, member.Login.AccessToken);

        var ending = EndAsync(app, alice, member, "remove");
        ShouldCancel(await alice.Agent.NextAsync(), countdown, device);
        while (!ending.IsCompleted)
        {
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await Task.WhenAny(ending, Task.Delay(TimeSpan.FromMilliseconds(50), Ct));
        }

        using var ended = await ending;
        ended.StatusCode.Should().Be(HttpStatusCode.NoContent, "the access ends whatever the PC does");
        (await app.StatusAsync(alice.Bearer)).GetProperty("schedule").GetProperty("countdownId").GetGuid().Should().Be(countdown);

        await alice.Agent.SendTextAsync(OutcomeOf(app, alice.Agent, countdown, "scheduled"));
        ShouldCancel(await alice.Agent.NextAsync(), countdown, device);
    }
}
