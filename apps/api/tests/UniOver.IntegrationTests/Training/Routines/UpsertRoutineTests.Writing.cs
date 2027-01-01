using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Training.Domain.Routines;
using static UniOver.IntegrationTests.Training.Routines.RoutineHelpers;

namespace UniOver.IntegrationTests.Training.Routines;

public sealed partial class UpsertRoutineTests
{
    [Fact]
    public async Task WithoutLogin_Returns401()
    {
        await using var app = await TrainingApp.StartAsync(postgres);

        using var response = await app.PutRoutineAsync(null, Guid.CreateVersion7(), Body(DateTimeOffset.UtcNow));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Put_CreatesTheRoutine_WithTheItemsInOrder_AndTheOwnersId()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var squat = CatalogId(0);
        var bench = CatalogId(1);

        using var response = await app.PutRoutineAsync(login, id, Body(
            DateTimeOffset.UtcNow,
            [Item(Guid.CreateVersion7(), squat, 0, sets: 4, repMin: 6, repMax: 10, rest: 120, note: "carga alta"), Item(Guid.CreateVersion7(), bench, 1)],
            name: "  A · Peito  ", position: 2, note: "  foco  "));
        var body = await TrainingApp.JsonAsync(response);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        body.GetProperty("id").GetGuid().Should().Be(id);
        body.GetProperty("name").GetString().Should().Be("A · Peito");
        body.GetProperty("position").GetInt32().Should().Be(2);
        body.GetProperty("active").GetBoolean().Should().BeTrue();
        body.GetProperty("note").GetString().Should().Be("foco");
        body.GetProperty("deleted").GetBoolean().Should().BeFalse();
        var items = body.GetProperty("items").EnumerateArray().ToList();
        items.Select(i => i.GetProperty("exerciseId").GetGuid()).Should().Equal(squat, bench);
        items[0].GetProperty("targetSets").GetInt32().Should().Be(4);
        items[0].GetProperty("repMin").GetInt32().Should().Be(6);
        items[0].GetProperty("repMax").GetInt32().Should().Be(10);
        items[0].GetProperty("restSeconds").GetInt32().Should().Be(120);
        items[0].GetProperty("note").GetString().Should().Be("carga alta");
        items[0].GetProperty("supersetGroup").ValueKind.Should().Be(JsonValueKind.Null);

        await using var db = app.Db();
        var row = await db.Set<Routine>().SingleAsync(r => r.Id == id, Ct);
        row.UserId.Should().Be(TrainingApp.UserIdOf(login));
        row.DeletedAt.Should().BeNull();
        (await ItemsOfAsync(app, id)).Should().HaveCount(2);
    }

    [Fact]
    public async Task Put_RecompactsThePositions_ByTheOrderTheDeviceSent()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var (a, b, c) = (Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7());

        using var response = await app.PutRoutineAsync(login, id, Body(
            DateTimeOffset.UtcNow, [Item(a, CatalogId(0), 30), Item(b, CatalogId(1), 5), Item(c, CatalogId(2), 17)]));
        var items = (await TrainingApp.JsonAsync(response)).GetProperty("items").EnumerateArray().ToList();

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        items.Select(i => i.GetProperty("id").GetGuid()).Should().Equal(b, c, a);
        items.Select(i => i.GetProperty("position").GetInt32()).Should().Equal(0, 1, 2);
        (await ItemsOfAsync(app, id)).Select(i => (i.Id, i.Position)).Should().Equal((b, 0), (c, 1), (a, 2));
    }

    [Fact]
    public async Task AnEmptyRoutine_IsValid()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(DateTimeOffset.UtcNow, items: []));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TrainingApp.JsonAsync(response)).GetProperty("items").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public async Task TheSameItemIdInTwoRoutines_NeverCollides()
    {
        // O id do item só é único dentro da rotina: o de outra rotina (ou de outra pessoa) não colide nem revela nada.
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var shared = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;

        using var first = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now, [Item(shared, CatalogId(0), 0)]));
        using var second = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(now, [Item(shared, CatalogId(0), 0)]));

        first.StatusCode.Should().Be(HttpStatusCode.OK);
        second.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task AnotherUsersRoutine_Returns404_AndStaysUntouched()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        await using (var db = app.Db())
        {
            db.Set<Routine>().Add(new Routine
            {
                Id = id, UserId = Guid.NewGuid(), Name = "Alheia", Position = 0, Active = true,
                CreatedAt = now, UpdatedAt = now, ClientUpdatedAt = now,
            });
            await db.SaveChangesAsync(Ct);
        }

        using var response = await app.PutRoutineAsync(login, id, Body(now.AddMinutes(1), name: "Roubada"));

        response.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await using var check = app.Db();
        (await check.Set<Routine>().SingleAsync(r => r.Id == id, Ct)).Name.Should().Be("Alheia");
        (await check.Set<RoutineItem>().AnyAsync(Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task Commands_AreRateLimited_With429AndRetryAfter()
    {
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { CommandsPermitted = 3 });
        var login = await app.LoginAsync();

        var statuses = new List<HttpStatusCode>();
        HttpResponseMessage? limited = null;
        for (var i = 0; i < 6; i++)
        {
            var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(DateTimeOffset.UtcNow));
            statuses.Add(response.StatusCode);
            if (response.StatusCode == HttpStatusCode.TooManyRequests)
            {
                limited = response;
                break;
            }

            response.Dispose();
        }

        statuses.Should().Contain(HttpStatusCode.TooManyRequests);
        statuses.Count(s => s == HttpStatusCode.OK).Should().Be(3);
        limited!.Headers.Contains("Retry-After").Should().BeTrue();
        (await TrainingAssertions.ProblemTypeAsync(limited)).Should().EndWith("rate-limited");
        limited.Dispose();
    }

    [Fact]
    public async Task ResponseJson_UsesCamelCase_AndNullsAreExplicit()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(DateTimeOffset.UtcNow, note: null));
        var body = await TrainingApp.JsonAsync(response);

        body.GetProperty("note").ValueKind.Should().Be(JsonValueKind.Null);
        body.TryGetProperty("clientUpdatedAt", out _).Should().BeTrue();
        body.TryGetProperty("updatedAt", out _).Should().BeTrue();
        body.GetProperty("items")[0].TryGetProperty("exerciseId", out _).Should().BeTrue();
    }
}
