using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Training.Domain.Routines;
using static UniOver.IntegrationTests.Training.Routines.RoutineHelpers;

namespace UniOver.IntegrationTests.Training.Routines;

public sealed partial class UpsertRoutineTests
{
    [Fact]
    public async Task SameKey_SameBody_ReturnsTheStoredResponse_WithoutExecutingAgain_AndDoesNotDuplicateItems()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var key = Guid.NewGuid();
        var body = Body(DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0), Item(Guid.CreateVersion7(), CatalogId(1), 1)]);

        using var first = await app.PutRoutineAsync(login, id, body, key);
        using var second = await app.PutRoutineAsync(login, id, body, key);

        first.StatusCode.Should().Be(HttpStatusCode.OK);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
        Replayed(first).Should().BeFalse();
        Replayed(second).Should().BeTrue();
        (await second.Content.ReadAsStringAsync(Ct)).Should().Be(await first.Content.ReadAsStringAsync(Ct));
        (await ItemsOfAsync(app, id)).Should().HaveCount(2);
    }

    [Fact]
    public async Task TheSameBodyWithANewKey_IsStillIdempotent_AndLeavesTheRowUntouched()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var body = Body(DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0)]);
        using (await app.PutRoutineAsync(login, id, body))
        {
        }

        DateTimeOffset before;
        await using (var db = app.Db())
        {
            before = (await db.Set<Routine>().SingleAsync(r => r.Id == id, Ct)).UpdatedAt;
        }

        using var again = await app.PutRoutineAsync(login, id, body);

        again.StatusCode.Should().Be(HttpStatusCode.OK);
        Replayed(again).Should().BeFalse("a chave é outra: o handler é quem garante a idempotência pelo id");
        await using var check = app.Db();
        (await check.Set<Routine>().SingleAsync(r => r.Id == id, Ct)).UpdatedAt.Should().Be(before);
        (await ItemsOfAsync(app, id)).Should().HaveCount(1);
    }

    [Fact]
    public async Task SameKey_DifferentBody_Returns422KeyReused()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var key = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now), key))
        {
        }

        using var second = await app.PutRoutineAsync(login, id, Body(now, name: "Outro nome"), key);

        second.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TrainingAssertions.ProblemTypeAsync(second)).Should().EndWith("idempotency-key-reused");
    }

    [Fact]
    public async Task MissingIdempotencyKey_RunsEveryTime_WithoutReplay()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        var url = $"/api/v1/training/routines/{Guid.CreateVersion7()}";
        var body = Body(DateTimeOffset.UtcNow);

        using var first = await app.SendAsync(HttpMethod.Put, url, body, login.AccessToken);
        using var second = await app.SendAsync(HttpMethod.Put, url, body, login.AccessToken);

        first.IsSuccessStatusCode.Should().BeTrue("sem chave a escrita segue sem proteção, nesta transição");
        second.IsSuccessStatusCode.Should().BeTrue();
        second.Headers.Contains("Idempotent-Replayed").Should().BeFalse("sem chave nada é guardado nem repetido");
    }
}
