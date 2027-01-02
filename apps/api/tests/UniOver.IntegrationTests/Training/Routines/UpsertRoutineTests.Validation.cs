using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Training.Domain;
using UniOver.Modules.Training.Domain.Routines;
using static UniOver.IntegrationTests.Training.Routines.RoutineHelpers;

namespace UniOver.IntegrationTests.Training.Routines;

public sealed partial class UpsertRoutineTests
{
    [Fact]
    public async Task UnknownExercise_Returns422ExerciseNotFound_AndCreatesNothing()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();

        using var response = await app.PutRoutineAsync(login, id, Body(
            DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0), Item(Guid.CreateVersion7(), Guid.NewGuid(), 1)]));

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TrainingAssertions.ProblemTypeAsync(response)).Should().EndWith("exercise-not-found");
        await using var db = app.Db();
        (await db.Set<Routine>().AnyAsync(r => r.Id == id, Ct)).Should().BeFalse();
        (await db.Set<RoutineItem>().AnyAsync(Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task AnotherUsersOwnExercise_CountsAsNotFound()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var foreign = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        await using (var db = app.Db())
        {
            db.Exercises.Add(new Exercise
            {
                Id = foreign, Slug = "alheio", Source = "own", Name = "Alheio", OwnerUserId = Guid.NewGuid(),
                Equipment = Equipment.Other, PrimaryMuscles = [Muscle.Chest], CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            });
            await db.SaveChangesAsync(Ct);
        }

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now, [Item(Guid.CreateVersion7(), foreign, 0)]));

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TrainingAssertions.ProblemTypeAsync(response)).Should().EndWith("exercise-not-found");
    }

    [Fact]
    public async Task OwnExercise_IsAccepted_EvenAfterItWasDeleted()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var own = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        using (var create = await app.PutCustomAsync(login, own, TrainingApp.CustomBody(now)))
        {
            create.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var routine = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now, [Item(Guid.CreateVersion7(), own, 0)])))
        {
            routine.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var delete = await app.PutCustomAsync(login, own, TrainingApp.CustomBody(now.AddSeconds(5), deleted: true)))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var late = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now.AddSeconds(6), [Item(Guid.CreateVersion7(), own, 0)]));

        late.StatusCode.Should().Be(HttpStatusCode.OK, "apagar um exercício num aparelho não pode falhar para sempre o pedido de outro");
    }

    [Fact]
    public async Task Supersets_OutOfOrder_Return422SupersetNotContiguous_AndCreateNothing()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();

        using var response = await app.PutRoutineAsync(login, id, Body(
            DateTimeOffset.UtcNow,
            [
                Item(Guid.CreateVersion7(), CatalogId(0), 0, superset: 1),
                Item(Guid.CreateVersion7(), CatalogId(1), 1),
                Item(Guid.CreateVersion7(), CatalogId(2), 2, superset: 1),
            ]));

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TrainingAssertions.ProblemTypeAsync(response)).Should().EndWith("superset-not-contiguous");
        await using var db = app.Db();
        (await db.Set<Routine>().AnyAsync(r => r.Id == id, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task Supersets_AreJudgedByPosition_NotByTheOrderOfTheArray()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var (a, b, c) = (Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7());

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(
            DateTimeOffset.UtcNow, [Item(a, CatalogId(0), 1, superset: 1), Item(b, CatalogId(1), 0), Item(c, CatalogId(2), 2, superset: 1)]));
        var items = (await TrainingApp.JsonAsync(response)).GetProperty("items").EnumerateArray().ToList();

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        items.Select(i => i.GetProperty("id").GetGuid()).Should().Equal(b, a, c);
        items.Select(i => i.GetProperty("supersetGroup").ValueKind).Should().Equal(JsonValueKind.Null, JsonValueKind.Number, JsonValueKind.Number);
    }

    [Fact]
    public async Task ALoneSupersetGroup_IsStoredAsNoGroup()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();

        using var response = await app.PutRoutineAsync(login, id, Body(
            DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0, superset: 3), Item(Guid.CreateVersion7(), CatalogId(1), 1)]));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ItemsOfAsync(app, id)).Should().OnlyContain(i => i.SupersetGroup == null);
    }

    [Fact]
    public async Task FortyItems_AreAccepted_AndFortyOneAreRefusedWith400()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var now = DateTimeOffset.UtcNow;
        object[] Items(int count) => [.. Enumerable.Range(0, count).Select(i => Item(Guid.CreateVersion7(), CatalogId(i % 40), i))];

        using var forty = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now, Items(40)));
        using var tooMany = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now, Items(41)));

        forty.StatusCode.Should().Be(HttpStatusCode.OK);
        tooMany.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TrainingApp.JsonAsync(tooMany)).GetProperty("errors").TryGetProperty("items", out _).Should().BeTrue();
    }

    [Theory]
    [InlineData("name")]
    [InlineData("position")]
    [InlineData("active")]
    [InlineData("items")]
    [InlineData("clientUpdatedAt")]
    public async Task MissingField_Returns400WithTheFieldName(string field)
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var body = new Dictionary<string, object?>
        {
            ["name"] = "A",
            ["position"] = 0,
            ["active"] = true,
            ["items"] = Array.Empty<object>(),
            ["clientUpdatedAt"] = DateTimeOffset.UtcNow,
            ["deleted"] = false,
        };
        body.Remove(field);

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), body);
        var problem = await TrainingApp.JsonAsync(response);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        problem.GetProperty("errors").TryGetProperty(field, out _).Should().BeTrue();
    }

    [Theory]
    [InlineData(0, 8, 12, 90)]
    [InlineData(21, 8, 12, 90)]
    [InlineData(3, 12, 8, 90)]
    [InlineData(3, 0, 12, 90)]
    [InlineData(3, 8, 101, 90)]
    [InlineData(3, 8, 12, 1801)]
    [InlineData(3, 8, 12, -1)]
    public async Task ItemOutOfLimits_Returns400(int sets, int repMin, int repMax, int rest)
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(
            DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0, sets, repMin, repMax, rest)]));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TrainingApp.JsonAsync(response)).GetProperty("errors").TryGetProperty("items[0]", out _).Should().BeTrue();
    }
}
