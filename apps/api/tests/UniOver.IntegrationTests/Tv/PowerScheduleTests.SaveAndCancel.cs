using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PowerSchedule;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class PowerScheduleTests
{
    [Fact]
    public async Task SaveChangeAndCancel_KeepOneActiveScheduleAndRejectOldVersion()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var due = app.Time.GetUtcNow().AddHours(1);
        var version = await ScheduleAsync(app, tvId, due);
        using (var read = await app.GetAsync($"/api/v1/tv/power/schedule?tvId={tvId}"))
        {
            var active = (await TvApp.JsonAsync(read)).GetProperty("active");
            active.GetProperty("timeZone").GetString().Should().Be("America/Sao_Paulo");
            active.GetProperty("dueAtUtc").GetDateTimeOffset().Should().Be(due);
        }

        using (var duplicate = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = due.AddMinutes(5), timeZone = "America/Sao_Paulo" }))
            duplicate.StatusCode.Should().Be(HttpStatusCode.Conflict);

        using (var invalidZone = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = due.AddMinutes(5), timeZone = "Pacific Standard Time", version }))
            invalidZone.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using (var change = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = due.AddMinutes(5), timeZone = "America/Sao_Paulo", version }))
            change.StatusCode.Should().Be(HttpStatusCode.OK);

        using var stale = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/power/schedule?tvId={tvId}&version={version}");
        stale.StatusCode.Should().Be(HttpStatusCode.Conflict);
        using var cancel = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/power/schedule?tvId={tvId}&version={version + 1}");
        cancel.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var db = app.Db();
        (await db.PowerSchedules.CountAsync(x => x.TvId == tvId && x.Status == Schedule.Pending, Ct)).Should().Be(0);
        (await db.CommandAudit.CountAsync(x => x.TvId == tvId && x.Command == TvCommandNames.PowerSchedule, Ct)).Should().Be(3);
    }

    private static async Task ShouldSayTheScheduleChangedAsync(HttpResponseMessage response)
    {
        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await TvApp.JsonAsync(response)).GetProperty("type").GetString().Should().EndWith("/power-schedule-changed");
    }

    [Fact]
    public async Task CancelWithTheVersionOnScreen_AfterARetryWhileOffline_IsAccepted()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var version = await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using (var scope = app.Services.CreateAsyncScope())
            (await scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct)).Should().Be(1);

        using var cancel = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/power/schedule?tvId={tvId}&version={version}");
        cancel.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await using var db = app.Db();
        (await db.PowerSchedules.SingleAsync(Ct)).Status.Should().Be(Schedule.Cancelled);
    }

    [Fact]
    public async Task CancelWhileTheCommandIsOnItsWay_IsRefusedAsChanged()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var version = await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        await using (var db = app.Db())
        {
            (await db.PowerSchedules.SingleAsync(Ct)).BeginDispatch(app.Time.GetUtcNow(), TimeSpan.FromMinutes(2));
            await db.SaveChangesAsync(Ct);
        }

        using var onScreen = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/power/schedule?tvId={tvId}&version={version}");
        await ShouldSayTheScheduleChangedAsync(onScreen);
        using var current = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/power/schedule?tvId={tvId}&version={version + 1}");
        await ShouldSayTheScheduleChangedAsync(current);
        await using var check = app.Db();
        (await check.PowerSchedules.SingleAsync(Ct)).Status.Should().Be(Schedule.Dispatching);
    }

    [Fact]
    public async Task TheSameCreationRepeated_ReturnsTheSavedSchedule()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var url = $"/api/v1/tv/power/schedule?tvId={tvId}";
        var due = app.Time.GetUtcNow().AddHours(1);
        var version = await ScheduleAsync(app, tvId, due);
        (await ScheduleAsync(app, tvId, due)).Should().Be(version);

        using var otherTime = await app.SendAsync(HttpMethod.Put, url, new { dueAtUtc = due.AddMinutes(5), timeZone = "America/Sao_Paulo" });
        await ShouldSayTheScheduleChangedAsync(otherTime);
        using var otherZone = await app.SendAsync(HttpMethod.Put, url, new { dueAtUtc = due, timeZone = "UTC" });
        await ShouldSayTheScheduleChangedAsync(otherZone);
        await using var db = app.Db();
        (await db.PowerSchedules.CountAsync(Ct)).Should().Be(1);
        (await db.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerSchedule, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task TheSameChangeRepeated_ReturnsTheSavedSchedule()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var due = app.Time.GetUtcNow().AddHours(1);
        var version = await ScheduleAsync(app, tvId, due);
        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var change = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
                new { dueAtUtc = due.AddMinutes(5), timeZone = "America/Sao_Paulo", version });
            change.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(change)).GetProperty("version").GetInt64().Should().Be(version + 1);
        }

        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerSchedule, Ct)).Should().Be(2);
    }

    [Fact]
    public async Task TheSameCancelRepeated_IsAccepted()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var version = await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddHours(1));
        var url = $"/api/v1/tv/power/schedule?tvId={tvId}&version=";
        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var cancel = await app.SendAsync(HttpMethod.Delete, url + version);
            cancel.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var other = await app.SendAsync(HttpMethod.Delete, url + (version + 1));
        await ShouldSayTheScheduleChangedAsync(other);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerSchedule, Ct)).Should().Be(2);
    }

    [Fact]
    public async Task ConcurrentCreations_LeaveOnlyOneActiveSchedule()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var due = app.Time.GetUtcNow().AddHours(1);
        var url = $"/api/v1/tv/power/schedule?tvId={tvId}";
        var requests = await Task.WhenAll(
            app.SendAsync(HttpMethod.Put, url, new { dueAtUtc = due, timeZone = "UTC" }),
            app.SendAsync(HttpMethod.Put, url, new { dueAtUtc = due.AddMinutes(1), timeZone = "UTC" }));
        using var first = requests[0];
        using var second = requests[1];
        requests.Select(x => x.StatusCode).Should().BeEquivalentTo(new[] { HttpStatusCode.OK, HttpStatusCode.Conflict });
        await using var db = app.Db();
        (await db.PowerSchedules.CountAsync(x => x.Status == Schedule.Pending, Ct)).Should().Be(1);
    }
}
