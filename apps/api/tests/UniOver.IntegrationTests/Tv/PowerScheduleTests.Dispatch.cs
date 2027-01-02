using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.PowerSchedule;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class PowerScheduleTests
{
    [Fact]
    public async Task CancelledJustBeforeDue_IsNeverClaimed()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var version = await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        using (var cancel = await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/power/schedule?tvId={tvId}&version={version}"))
            cancel.StatusCode.Should().Be(HttpStatusCode.NoContent);
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using var scope = app.Services.CreateAsyncScope();
        (await scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct)).Should().Be(0);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerOff, Ct)).Should().Be(0);
    }

    [Fact]
    public async Task UncertainAgentReply_IsRecordedWithoutRetry()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains("tv.power.off.v1") == true,
            "capacidade de desligamento seguro");
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using var scope = app.Services.CreateAsyncScope();
        var worker = scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>();
        var run = worker.RunOnceAsync(Ct);
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command, TvApp.Failed(TvAgentCodes.Uncertain));
        (await run).Should().Be(1);
        (await worker.RunOnceAsync(Ct)).Should().Be(0);
        await using var db = app.Db();
        (await db.PowerSchedules.SingleAsync(Ct)).Result.Should().Be("uncertain");
    }

    [Fact]
    public async Task ConcurrentWorkers_ClaimOneScheduleOnly()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        await agent.SendHelloAsync("1.0.0", "tv.remote", "tv.power.off.v1");
        await TvApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Capabilities.Contains("tv.power.off.v1") == true,
            "capacidade de desligamento seguro");
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using var first = app.Services.CreateAsyncScope();
        await using var second = app.Services.CreateAsyncScope();
        var one = first.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct);
        var two = second.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.power.off.v1");
        await TvApp.ReplyAsync(agent, command);
        var runs = await Task.WhenAll(one, two);
        runs.Sum().Should().Be(1);
        await using var db = app.Db();
        (await db.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerOff, Ct)).Should().Be(1);
    }

    [Fact]
    public async Task ExpiredDispatch_IsMarkedUncertainWithoutRetry()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        await using (var db = app.Db())
        {
            var schedule = await db.PowerSchedules.SingleAsync(Ct);
            schedule.BeginDispatch(app.Time.GetUtcNow(), TimeSpan.FromSeconds(1));
            await db.SaveChangesAsync(Ct);
        }
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using var scope = app.Services.CreateAsyncScope();
        var worker = scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>();
        (await worker.RunOnceAsync(Ct)).Should().Be(1);
        (await worker.RunOnceAsync(Ct)).Should().Be(0);
        await using var check = app.Db();
        (await check.PowerSchedules.SingleAsync(Ct)).Result.Should().Be("uncertain");
        (await check.CommandAudit.CountAsync(x => x.Command == TvCommandNames.PowerOff, Ct)).Should().Be(1);
    }
}
