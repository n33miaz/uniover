using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.BuildingBlocks.Persistence;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.SharedKernel.Usage;

namespace UniOver.IntegrationTests.Devices.PcControl;

/// <summary>The time of use of the PC (ADR 0051): what counts, for whom, and how the limit ends what is open.</summary>
[Collection(PostgresGroup.Name)]
public sealed class PcUsageTimeTests(PostgresFixture postgres)
{
    private const string UnlockSection = "Modules:Devices:UnlockApproval:";

    private static readonly TimeSpan Step = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // ---- helpers ----

    private static async Task<IReadOnlyList<UsageStretch>> StretchesAsync(TransportApp app, Guid person)
    {
        await using var scope = app.App.Services.CreateAsyncScope();
        var now = app.App.Time.GetUtcNow();
        return await scope.ServiceProvider.GetServices<IUsageTimeSource>().Single(s => s.ModulePermission == AccessPermissions.PcModule)
            .ReadAsync(person, now.AddDays(-1), now.AddTicks(1), Ct);
    }

    private static async Task<JsonElement> PcTimeAsync(TransportApp app, string bearer)
    {
        using var response = await app.SendAsync(HttpMethod.Get, "/api/v1/identity/me/usage", bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(response)).GetProperty("modules").EnumerateArray()
            .Single(m => m.GetProperty("module").GetString() == AccessPermissions.PcModule);
    }

    /// <summary>The same limit for every day: minutes, or hours that are far from now.</summary>
    private static async Task LimitAsync(TransportApp app, GuestSession person, int? minutes)
    {
        var closed = app.App.Time.GetUtcNow().Hour < 12 ? new { from = "20:00", to = "21:00" } : new { from = "02:00", to = "03:00" };
        var days = Enum.GetNames<DayOfWeek>().Select(day => new { day = day.ToLowerInvariant(), minutes, hours = minutes is null ? new[] { closed } : [] });
        using var response = await app.SendAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{person.UserId}/limits", app.Login.AccessToken,
            new { timeZone = "Etc/UTC", modules = new[] { new { module = AccessPermissions.PcModule, days } } });
        response.IsSuccessStatusCode.Should().BeTrue(await response.Content.ReadAsStringAsync(Ct));
    }

    /// <summary>The use of the tests lasts minutes: it must not cross the midnight of the limits.</summary>
    private static void AwayFromMidnight(TransportApp app)
    {
        if (app.App.Time.GetUtcNow() is { Hour: 23 } now)
        {
            app.App.Time.Advance(TimeSpan.FromMinutes(61 - now.Minute));
        }
    }

    private static async Task PassAsync(TransportApp app, FakeAgent agent, TimeSpan total)
    {
        for (var elapsed = TimeSpan.Zero; elapsed < total; elapsed += Step)
        {
            app.App.Time.Advance(Step);
            await agent.SendTextAsync(agent.Envelope("agent.keepalive.v1", new JsonObject()));
            await Task.Delay(40, Ct);
        }
    }

    private static async Task ReportAsync(TransportApp app, Guid session, int totalSeconds, string bearer)
    {
        using var response = await app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/{session}/usage", bearer, new { totalSeconds });
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    private static string TypeOf(JsonElement message) => message.GetProperty("type").GetString()!;

    /// <summary>Opens the channel of the files, with the confirmation the passkey would have recorded.</summary>
    private static async Task<Guid> OpenFilesAsync(TransportApp app, PcOwner person, Guid control)
    {
        var token = new JsonWebTokenHandler().ReadJsonWebToken(person.Bearer);
        await using (var scope = app.App.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                Guid.Parse(token.Subject), Guid.Parse(token.GetClaim("sid").Value), PcFilesEndpoints.StepUpAction,
                app.App.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        var asking = app.App.SendAsync(HttpMethod.Get, $"{PcSharingApp.Prefix}/files/roots", null, person.Bearer);
        var command = await person.Agent.NextAsync();
        var id = command.GetProperty("id").GetGuid();
        await person.Agent.SendTextAsync(person.Agent.Envelope(
            "pc.files.roots.v1", new JsonObject { ["roots"] = new JsonArray(), ["at"] = "2026-11-01T14:00:00Z" }, id));
        await person.Agent.SendTextAsync(person.Agent.Envelope("command.result.v1", new JsonObject { ["ok"] = true }, id));
        using var response = await asking.WaitAsync(FakeAgent.Patience, Ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));

        var (offer, status, _) = await app.RunAsync(
            person.Agent, "rtc/offer", PcSharingApp.AttachedOffer("files", control), person.Bearer, person.Pc.Id);
        status.Should().Be(HttpStatusCode.OK);
        return offer.GetProperty("body").GetProperty("sessionId").GetGuid();
    }

    // ---- what counts ----

    [Fact]
    public async Task WhatGoesThroughTheServer_CountsForWhoUsedThePc_AndNeverForItsOwner()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var member = await app.PersonAsync("Bruno");
        var bearer = member.Login.AccessToken;
        await app.ShareAsync(alice, bearer, "power");
        var first = app.App.Time.GetUtcNow();

        await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, bearer, alice.Pc.Id);
        app.App.Time.Advance(TimeSpan.FromSeconds(10));
        await app.RunAsync(alice.Agent, "click", new { button = "LEFT" }, bearer, alice.Pc.Id);
        using (var moved = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/pointer", bearer, new { dx = 4, dy = 2 }))
        {
            moved.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await alice.Agent.NextAsync()).GetProperty("type").GetString().Should().Be("pc.pointer.v1");

        var stretches = await StretchesAsync(app, member.UserId);
        stretches.Sum(s => s.Actions).Should().Be(3);
        stretches.Min(s => s.From).Should().Be(first);
        stretches.Max(s => s.To).Should().Be(first.AddSeconds(10));
        stretches.Should().OnlyContain(s => s.UserId == member.UserId && s.DeviceName == "PC de Alice");
        (await StretchesAsync(app, alice.Session.UserId)).Should().BeEmpty("the owner of the PC did not use it");
        var time = await PcTimeAsync(app, bearer);
        time.GetProperty("measured").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task WhatTheAppRepeatsByItself_AndWhatThePcRefused_DoNotCount()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice", [.. PcSharingApp.Capabilities, "pc.media.state.v1"]);

        // The screen open: the state, what is playing and the sign that a held button is still held.
        await app.StatusAsync(alice.Bearer);
        var playing = app.App.SendAsync(HttpMethod.Get, "/api/v1/pc/now-playing", null, alice.Bearer);
        TypeOf(await alice.Agent.AnswerAsync()).Should().Be("pc.media.query.v1");
        using (var read = await playing.WaitAsync(FakeAgent.Patience, Ct))
        {
            read.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var still = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/pointer", alice.Bearer, new { dx = 0, dy = 0 }))
        {
            still.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await alice.Agent.NextAsync();
        var pressing = app.App.SendAsync(HttpMethod.Post, "/api/v1/pc/key", new { key = "ENTER" }, alice.Bearer);
        await alice.Agent.AnswerAsync("device_denied");
        using (var refused = await pressing.WaitAsync(FakeAgent.Patience, Ct))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }

        (await StretchesAsync(app, alice.Session.UserId)).Should().BeEmpty();
    }

    [Fact]
    public async Task AnOpenChannel_CountsBeforeItCloses_AndOnlyWhatItCarried()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        var opened = app.App.Time.GetUtcNow();
        var (session, _) = await app.OpenChannelAsync(alice, alice.Bearer);

        await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
        (await StretchesAsync(app, alice.Session.UserId)).Should().BeEmpty("a channel open without an action is not use");

        await ReportAsync(app, session, 20, alice.Bearer);
        await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
        await ReportAsync(app, session, 50, alice.Bearer);
        await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
        await ReportAsync(app, session, 50, alice.Bearer);

        var expected = new UsageStretch(alice.Session.UserId, opened, opened.AddMinutes(2), 50, "PC de Alice");
        (await StretchesAsync(app, alice.Session.UserId)).Should().Equal(expected);

        // The last sum comes after the channel closed, and is worth no more than until then.
        using (var closed = await app.SendAsync(HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/{session}/close", alice.Bearer))
        {
            closed.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        app.App.Time.Advance(TimeSpan.FromSeconds(20));
        await ReportAsync(app, session, 60, alice.Bearer);
        (await StretchesAsync(app, alice.Session.UserId)).Should().Equal(expected with { To = opened.AddMinutes(3), Actions = 60 });
    }

    [Fact]
    public async Task WhatWasUsed_IsWrittenFromTimeToTime_OverTheSameRow_AndWhenTheApiStops()
    {
        TestDatabase database;
        Guid person;
        Guid session;

        // Other services wait for one minute: with an interval of its own, the wait of the writer is told apart from theirs.
        var interval = TimeSpan.FromSeconds(59);
        await using (var app = await PcSharingApp.StartAsync(
            postgres, new Dictionary<string, string?> { ["Modules:Devices:PcUsageTime:SaveSeconds"] = "59" }))
        {
            database = app.App.Database;
            await using var alice = await app.OwnerAsync("Alice");
            person = alice.Session.UserId;
            (session, _) = await app.OpenChannelAsync(alice, alice.Bearer);
            await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
            await ReportAsync(app, session, 30, alice.Bearer);
            (await RowsAsync(database)).Should().BeEmpty("the report of the app does not touch the database");
            await WriterWaitsAsync(1);
            await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
            await TransportApp.WaitUntilAsync(async () => (await RowsAsync(database)).Count == 1, "the first writing");
            await ReportAsync(app, session, 70, alice.Bearer);
            await WriterWaitsAsync(2);
            await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
            await TransportApp.WaitUntilAsync(async () => (await RowsAsync(database)).Any(r => r.Actions == 70), "the second writing");
            (await RowsAsync(database)).Should().ContainSingle().Which.Id.Should().Be(session);

            await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, alice.Bearer);

            // The delay of the writer counts from when it wakes: the clock only moves after that.
            Task WriterWaitsAsync(int times) => TransportApp.WaitUntilAsync(
                () => app.App.Time.CreatedTimers.Count(t => t.Due == interval) >= times, $"the wait {times} of the writer");
        }

        var rows = await RowsAsync(database);
        rows.Should().HaveCount(2).And.OnlyContain(r => r.UserId == person);
        rows.Single(r => r.Id != session).Actions.Should().Be(1);
    }

    private static async Task<List<PcUsage>> RowsAsync(TestDatabase database)
    {
        await using var db = DevicesApp.CreateContext(database.OwnerConnection);
        return await db.PcUsage.AsNoTracking().ToListAsync(Ct);
    }

    [Fact]
    public async Task TheUseThatNobodyReadsAnyMore_IsErasedWithTheDailyCleaning()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");
        await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, alice.Bearer);
        var writer = app.App.Services.GetServices<IHostedService>().OfType<PcUsageWriter>().Single();
        await writer.SaveAsync(Ct);
        app.App.Time.Advance(TimeSpan.FromDays(10));
        app.App.Services.GetRequiredService<PcUsageLedger>().Command(alice.Session.UserId, alice.Pc.Id);
        await writer.SaveAsync(Ct);
        (await RowsAsync(app.App.Database)).Should().HaveCount(2);

        app.App.Time.Advance(TimeSpan.FromDays(26));
        var results = await app.App.Services.GetRequiredService<AuditPurgeService>().RunOnceAsync(Ct);

        results.Single(r => r.Name == PcPowerOutcomeRetention.JobName).Succeeded.Should().BeTrue();
        (await RowsAsync(app.App.Database)).Should().ContainSingle("the older one passed the 35 days");
    }

    // ---- the limit ends what is open ----

    [Fact]
    public async Task WhenTheMinutesEnd_TheControlTheScreenAndTheFilesOfAnOpenChannelEnd()
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        AwayFromMidnight(app);
        await using var alice = await app.OwnerAsync("Alice");
        await LimitAsync(app, alice.Session, 6);
        var (control, _) = await app.OpenChannelAsync(alice, alice.Bearer);
        var (screen, _) = await app.OpenChannelAsync(alice, alice.Bearer, control);
        var files = await OpenFilesAsync(app, alice, control);

        for (var minute = 1; minute <= 5; minute++)
        {
            await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));
            await ReportAsync(app, control, 50 * minute, alice.Bearer);
        }

        (await PcTimeAsync(app, alice.Bearer)).GetProperty("minutesLeftToday").GetInt32().Should().Be(1);
        await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(1));

        var ended = new[] { await alice.Agent.NextAsync(), await alice.Agent.NextAsync(), await alice.Agent.NextAsync() };
        ended.Should().OnlyContain(m => TypeOf(m) == "pc.rtc.close.v1");
        ended.Select(m => m.GetProperty("body").GetProperty("sessionId").GetGuid()).Should().BeEquivalentTo([control, screen, files]);
        ended.Should().OnlyContain(m => m.GetProperty("body").GetProperty("reason").GetString() == "revoked");
        using var after = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/rtc/offer", alice.Bearer, new { sdp = PcSharingApp.FakeSdp });
        await after.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "usage-time");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WhenTheMinutesOfTheCommandsEnd_WhatIsHeldIsReleased(bool ownPc)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        AwayFromMidnight(app);
        await using var alice = await app.OwnerAsync("Alice");
        var person = ownPc ? alice.Session : await app.PersonAsync("Bruno");
        var bearer = person.Login.AccessToken;
        if (!ownPc)
        {
            await app.ShareAsync(alice, bearer);
        }

        await LimitAsync(app, person, 6);
        await app.RunAsync(alice.Agent, "key", new { key = "ENTER" }, bearer, alice.Pc.Id);
        await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(4));
        await app.RunAsync(alice.Agent, "key", new { key = "ALT", action = "DOWN" }, bearer, alice.Pc.Id);
        await app.RunAsync(alice.Agent, "click", new { button = "LEFT", action = "DOWN" }, bearer, alice.Pc.Id);

        await PassAsync(app, alice.Agent, TimeSpan.FromMinutes(2));

        var released = new[] { await alice.Agent.NextAsync(), await alice.Agent.NextAsync() };
        released.Select(TypeOf).Should().BeEquivalentTo("pc.key.v2", "pc.click.v1");
        released.Should().OnlyContain(m => m.GetProperty("body").GetProperty("action").GetString() == "UP");
        using var after = await app.SendAsync(HttpMethod.Post, "/api/v1/pc/key", bearer, new { key = "ENTER" });
        await after.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "usage-time");
    }

    // ---- the reason of the refusal ----

    [Theory]
    [InlineData(false, "usage-time")]
    [InlineData(true, "pc-direct-forbidden")]
    public async Task TheDirectChannel_SaysWhetherItWasTheTimeOrThePermission(bool lost, string type)
    {
        await using var app = await PcSharingApp.StartAsync(postgres);
        await using var alice = await app.OwnerAsync("Alice");

        // With the TV still open the route lets the person in, and the refusal is the one of the handler.
        var person = await app.PersonAsync("Bruno", "module:tv", "tv:control", "module:pc", "pc:screen");
        var bearer = person.Login.AccessToken;
        await app.ShareAsync(alice, bearer, "screen");
        var (control, _) = await app.OpenChannelAsync(alice, bearer);
        var (screen, _) = await app.OpenChannelAsync(alice, bearer, control);
        if (lost)
        {
            using var taken = await PcMemberAccessTests.TakeTheModuleAsync(app, person, "module:tv", "tv:control");
            taken.IsSuccessStatusCode.Should().BeTrue();
        }
        else
        {
            await LimitAsync(app, person, null);
        }

        using var extended = await app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/{screen}/extend", bearer, new { parentSessionId = control });
        await extended.ShouldBeProblemAsync(HttpStatusCode.Forbidden, type);
        using var offered = await app.SendAsync(
            HttpMethod.Post, $"{PcSharingApp.Prefix}/rtc/offer", bearer, new { sdp = PcSharingApp.FakeSdp });
        await offered.ShouldBeProblemAsync(HttpStatusCode.Forbidden, type);
    }

    [Fact]
    public async Task TheCodeOfTheLock_IsRefusedByTheTime_WithItsReason()
    {
        await using var app = await PcSharingApp.StartAsync(postgres, new Dictionary<string, string?>
        {
            [UnlockSection + "Enabled"] = "true",
            [UnlockSection + "SigningKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
        });
        await using var alice = await app.OwnerAsync("Alice");
        var url = $"/api/v1/devices/agents/{alice.Pc.Id}/unlock-trust";
        using (var open = await app.SendAsync(HttpMethod.Get, url, alice.Bearer))
        {
            open.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await LimitAsync(app, alice.Session, null);

        using var closed = await app.SendAsync(HttpMethod.Get, url, alice.Bearer);
        await closed.ShouldBeProblemAsync(HttpStatusCode.Forbidden, "usage-time");
    }
}
