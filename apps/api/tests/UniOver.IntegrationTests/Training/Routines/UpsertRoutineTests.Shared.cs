using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Training.Domain.Routines;

namespace UniOver.IntegrationTests.Training.Routines;

[Collection(PostgresGroup.Name)]
public sealed partial class UpsertRoutineTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static bool Replayed(HttpResponseMessage response) =>
        response.Headers.TryGetValues("Idempotent-Replayed", out var values) && values.Contains("true");

    private static async Task<List<RoutineItem>> ItemsOfAsync(TrainingApp app, Guid routineId)
    {
        await using var db = app.Db();
        return await db.Set<RoutineItem>().AsNoTracking().Where(i => i.RoutineId == routineId).OrderBy(i => i.Position).ToListAsync(Ct);
    }
}
