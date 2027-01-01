using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.IntegrationTests.Tv;

[Collection(PostgresGroup.Name)]
public sealed partial class PowerScheduleTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // Os testes que chamam o despachante à mão rodam sem o laço do host (ele acordaria sozinho no instante combinado).
    private static readonly TvAppOptions Manual = new() { ManualPowerOff = true };

    private static async Task<Guid> ConfigureAsync(TvApp app)
    {
        // A TV padrão já existe (a da instalação, ligada ao computador do teste): o agendamento é dela.
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct);
    }

    private static async Task<long> ScheduleAsync(TvApp app, Guid tvId, DateTimeOffset due)
    {
        using var response = await app.SendAsync(HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={tvId}",
            new { dueAtUtc = due, timeZone = "America/Sao_Paulo" });
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("version").GetInt64();
    }

    // Muda a hora combinada direto no banco: avançar o relógio em minutos faria o worker do próprio host agir no meio do caminho.
    private static Task SetDueAgoAsync(TvApp app, TimeSpan ago) =>
        app.ExecuteSqlAsync($"UPDATE tv.power_schedules SET due_at_utc = '{app.Time.GetUtcNow().Subtract(ago):O}'");

    private static Task WaitForResultAsync(TvApp app, string result) =>
        TvApp.WaitUntilAsync(async () =>
        {
            await using var db = app.Db();
            return await db.PowerSchedules.AnyAsync(x => x.Status == Schedule.Completed && x.Result == result, Ct);
        }, $"agendamento encerrado como {result}");
}
