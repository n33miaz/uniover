using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class SiriTests
{
    // ---- a conta continua mandando mais que a chave ----

    [Fact]
    public async Task AKeyOfAnAccountThatLostThePermission_IsDenied_ForThatActionOnly()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var guest = await app.NewHouseGuestAsync("só controle", ["module:tv", "tv:control"], ipSuffix: 71);

        // A API só cria chave para o administrador; este convidado ganhou uma por fora para provar a conferência a cada uso.
        var (secret, hash) = SiriSecrets.New();
        await using (var db = app.Db())
        {
            db.SiriTokens.Add(SiriToken.Create(
                guest.UserId, setup.TvId, "convidado", hash, ["power_off", "volume_up"], app.Time.GetUtcNow(), expiresAt: null));
            await db.SaveChangesAsync(Ct);
        }

        await using var agent = await app.ConnectAndWaitAsync();

        using var power = await TriggerAsync(app, secret, new { tv = setup.TvId, action = "power_off" });
        power.StatusCode.Should().Be(HttpStatusCode.Forbidden, "ele não tem tv:power, mesmo com a ação na chave");

        await using var check = app.Db();
        var denied = await check.CommandAudit.AsNoTracking().SingleAsync(a => a.Command == TvCommandNames.SiriDenied, Ct);
        denied.ErrorCode.Should().Be("permission_lost");
        denied.UserId.Should().Be(guest.UserId);

        var request = TriggerAsync(app, secret, new { tv = setup.TvId, action = "volume_up" });
        var command = await TvApp.NextCommandAsync(agent);
        await TvApp.ReplyAsync(agent, command);
        using var volume = await Within(request);
        volume.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task AKeyOfAnAccountOutOfItsTime_SaysSo_InTheAnswerAndInTheTrail()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var guest = await app.NewHouseGuestAsync("sem tempo", ["module:tv", "tv:control"], ipSuffix: 73);
        var now = app.Time.GetUtcNow();
        var (secret, hash) = SiriSecrets.New();
        await using (var db = app.Db())
        {
            db.SiriTokens.Add(SiriToken.Create(guest.UserId, setup.TvId, "convidado", hash, ["power_off", "volume_up"], now, expiresAt: null));
            await db.SaveChangesAsync(Ct);
        }

        await using (var identity = app.Identity())
        {
            identity.UsageLimits.Add(UsageLimit.Create(
                guest.UserId, "module:tv", [.. Enum.GetValues<DayOfWeek>().Select(day => new DayUsageRule(day, 0, []))], setup.OwnerId, now));
            await identity.SaveChangesAsync(Ct);
        }

        // Past the short cache of the account, which may have been read before the limit.
        app.Time.Advance(TimeSpan.FromSeconds(31));

        using var volume = await TriggerAsync(app, secret, new { action = "volume_up" });
        volume.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await TvApp.JsonAsync(volume)).GetProperty("type").GetString().Should().EndWith("/usage-time");

        // Without the permission of the action, the time is not the reason.
        using var power = await TriggerAsync(app, secret, new { action = "power_off" });
        power.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await power.Content.ReadAsStringAsync(Ct)).Should().NotContain("usage-time");

        await using var check = app.Db();
        var denied = await check.CommandAudit.AsNoTracking().Where(a => a.Command == TvCommandNames.SiriDenied).ToListAsync(Ct);
        denied.Select(a => (a.Detail, a.ErrorCode)).Should().BeEquivalentTo([("volume_up", "usage_time"), ("power_off", "permission_lost")]);
    }

    [Fact]
    public async Task AKeyOfARevokedAccount_StopsWorking()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var guest = await app.NewHouseGuestAsync("saiu", ["module:tv", "tv:control"], ipSuffix: 72);
        var (secret, hash) = SiriSecrets.New();
        await using (var db = app.Db())
        {
            db.SiriTokens.Add(SiriToken.Create(guest.UserId, setup.TvId, "convidado", hash, ["volume_up"], app.Time.GetUtcNow(), expiresAt: null));
            await db.SaveChangesAsync(Ct);
        }

        await using (var identity = app.Identity())
        {
            await identity.Users.Where(u => u.Id == guest.UserId)
                .ExecuteUpdateAsync(set => set.SetProperty(u => u.DisabledAt, app.Time.GetUtcNow()), Ct);
        }

        // O cache curto da conta vale por até 30 segundos.
        app.Time.Advance(TimeSpan.FromMinutes(2));

        using var response = await TriggerAsync(app, secret, new { tv = setup.TvId, action = "volume_up" });

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ATvDeletedAfterTheKeyWasCreated_Returns404()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var setup = await SetUpAsync(app);
        var token = await NewTokenAsync(app, setup);
        await using (var db = app.Db())
        {
            await db.Tvs.Where(t => t.Id == setup.TvId).ExecuteDeleteAsync(Ct);
        }

        using var response = await TriggerAsync(app, token, new { tv = setup.TvId, action = "volume_up" });

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
    }
}
