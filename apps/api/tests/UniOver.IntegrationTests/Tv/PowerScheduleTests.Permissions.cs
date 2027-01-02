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
    public async Task GuestWithoutPower_CannotReadOrCreateSchedule()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var guest = await app.NewHouseGuestAsync("Convidado", ["module:tv", "tv:control"], 88);
        using var read = await app.GetAsync($"/api/v1/tv/power/schedule?tvId={tvId}", guest.Login.AccessToken);
        read.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        using var save = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = app.Time.GetUtcNow().AddHours(1), timeZone = "America/Sao_Paulo" }, guest.Login.AccessToken);
        save.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task GuestOfAnotherTv_CannotReadThisSchedule()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var guest = await app.NewGuestAsync("Convidado", ["module:tv", "tv:power"], 90);
        await using (var db = app.Db())
        {
            var other = ConfiguredTv.Create("Outra", "outro-agente", false, Guid.NewGuid(), app.Time.GetUtcNow());
            db.Tvs.Add(other);
            db.TvMembers.Add(TvMember.Create(other.Id, guest.UserId, app.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }
        using var read = await app.GetAsync($"/api/v1/tv/power/schedule?tvId={tvId}", guest.Login.AccessToken);
        read.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task ReboundTv_CancelsInsteadOfFollowingTheNewAgent()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        await ScheduleAsync(app, tvId, app.Time.GetUtcNow().AddSeconds(1));
        await using (var db = app.Db())
        {
            var tv = await db.Tvs.SingleAsync(Ct);
            tv.Rebind("outro-agente", null, Guid.NewGuid(), app.Time.GetUtcNow());
            await db.SaveChangesAsync(Ct);
        }
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using var scope = app.Services.CreateAsyncScope();
        (await scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct)).Should().Be(1);
        await using var check = app.Db();
        var schedule = await check.PowerSchedules.SingleAsync(Ct);
        schedule.Status.Should().Be(Schedule.Cancelled);
        schedule.Reason.Should().Be("tv_changed");
    }

    [Fact]
    public async Task GuestRemovedFromTv_CancelsAtDispatch()
    {
        await using var app = await TvApp.StartAsync(postgres, Manual);
        var tvId = await ConfigureAsync(app);
        var guest = await app.NewHouseGuestAsync("Convidado", ["module:tv", "tv:power"], 89);
        using (var save = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = app.Time.GetUtcNow().AddSeconds(1), timeZone = "America/Sao_Paulo" }, guest.Login.AccessToken))
            save.StatusCode.Should().Be(HttpStatusCode.OK);
        await using (var db = app.Db())
        {
            await db.TvMembers.Where(m => m.TvId == tvId && m.UserId == guest.UserId).ExecuteDeleteAsync(Ct);
        }
        app.Time.Advance(TimeSpan.FromSeconds(2));
        await using var scope = app.Services.CreateAsyncScope();
        (await scope.ServiceProvider.GetRequiredService<ScheduledPowerOffDispatcher>().RunOnceAsync(Ct)).Should().Be(1);
        await using var check = app.Db();
        (await check.PowerSchedules.SingleAsync(Ct)).Reason.Should().Be("permission_removed");
    }

    [Fact]
    public async Task RemovedPowerPermission_CancelsAtDispatch()
    {
        // Sem o ajuste Manual: quem despacha é o laço do host, acordado no instante combinado.
        await using var app = await TvApp.StartAsync(postgres);
        var tvId = await ConfigureAsync(app);
        var guest = await app.NewHouseGuestAsync("Convidado", ["module:tv", "tv:power"], 91);
        using (var save = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = app.Time.GetUtcNow().AddSeconds(1), timeZone = "America/Sao_Paulo" }, guest.Login.AccessToken))
            save.StatusCode.Should().Be(HttpStatusCode.OK);
        await using (var identity = app.Identity())
            await identity.UserGrants.Where(x => x.UserId == guest.UserId && x.Permission == "tv:power").ExecuteDeleteAsync(Ct);

        // A porta de permissões tem cache curto; o relógio avança além dele antes do disparo. O laço do host dorme até o
        // instante combinado e o relógio falso só anda quando o teste manda: a cada olhada o relógio anda mais um pouco.
        app.Time.Advance(TimeSpan.FromSeconds(31));
        await TvApp.WaitUntilAsync(async () =>
        {
            app.Time.Advance(TimeSpan.FromSeconds(1));
            await using var db = app.Db();
            return await db.PowerSchedules.AnyAsync(x => x.Status == Schedule.Cancelled && x.Reason == "permission_removed", Ct);
        }, "agendamento cancelado após retirada da permissão");
    }
}
