using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Training.Domain.Routines;
using static UniOver.IntegrationTests.Training.Routines.RoutineHelpers;

namespace UniOver.IntegrationTests.Training.Routines;

public sealed partial class UpsertRoutineTests
{
    [Fact]
    public async Task Edit_SwapsTheItemsTogether_KeepingTheOnesWithTheSameId_AndDroppingWhatLeft()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var (a, b, c, d) = (Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7(), Guid.CreateVersion7());
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now, [Item(a, CatalogId(0), 0), Item(b, CatalogId(1), 1), Item(c, CatalogId(2), 2)])))
        {
        }

        using var edit = await app.PutRoutineAsync(login, id, Body(
            now.AddSeconds(10), [Item(d, CatalogId(3), 0, sets: 5), Item(b, CatalogId(1), 1, sets: 4, rest: 60)], name: "A editada"));
        var body = await TrainingApp.JsonAsync(edit);

        edit.StatusCode.Should().Be(HttpStatusCode.OK);
        body.GetProperty("name").GetString().Should().Be("A editada");
        body.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetGuid()).Should().Equal(d, b);
        var items = await ItemsOfAsync(app, id);
        items.Select(i => i.Id).Should().Equal(d, b);
        items.Should().NotContain(i => i.Id == a || i.Id == c, "item que sumiu do corpo some do banco");
        items[1].TargetSets.Should().Be(4);
        items[1].RestSeconds.Should().Be(60);
        await using var db = app.Db();
        (await db.Set<RoutineItem>().CountAsync(Ct)).Should().Be(2);
    }

    [Fact]
    public async Task Edit_CanReplaceEveryItemWithNewIds_AndMoveAnExerciseToAnotherPosition()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var (a, b) = (Guid.CreateVersion7(), Guid.CreateVersion7());
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now, [Item(a, CatalogId(0), 0), Item(b, CatalogId(1), 1)])))
        {
        }

        using var swap = await app.PutRoutineAsync(login, id, Body(now.AddSeconds(5), [Item(b, CatalogId(1), 0), Item(a, CatalogId(0), 1)]));
        swap.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ItemsOfAsync(app, id)).Select(i => i.Id).Should().Equal(b, a);

        var fresh = new[] { Guid.CreateVersion7(), Guid.CreateVersion7() };
        using var replace = await app.PutRoutineAsync(login, id, Body(now.AddSeconds(10), [Item(fresh[0], CatalogId(4), 0), Item(fresh[1], CatalogId(5), 1)]));
        replace.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ItemsOfAsync(app, id)).Select(i => i.Id).Should().Equal(fresh);
    }

    [Fact]
    public async Task OlderPut_IsIgnored_AndTheStoredRoutineComesBack()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var item = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now, [Item(item, CatalogId(0), 0)], name: "Novo")))
        {
        }

        using var older = await app.PutRoutineAsync(login, id, Body(now.AddMinutes(-5), [Item(Guid.CreateVersion7(), CatalogId(1), 0)], name: "Velho"));
        var body = await TrainingApp.JsonAsync(older);

        older.StatusCode.Should().Be(HttpStatusCode.OK);
        body.GetProperty("name").GetString().Should().Be("Novo");
        body.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetGuid()).Should().Equal(item);
        (await ItemsOfAsync(app, id)).Should().ContainSingle().Which.Id.Should().Be(item);
    }

    [Fact]
    public async Task NewerWrite_UpdatesTheRoutine_AndMovesTheServerClock()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now, name: "Antes")))
        {
        }

        DateTimeOffset before;
        await using (var db = app.Db())
        {
            before = (await db.Set<Routine>().SingleAsync(r => r.Id == id, Ct)).UpdatedAt;
        }

        using var newer = await app.PutRoutineAsync(login, id, Body(now.AddSeconds(30), name: "Depois", active: false));

        newer.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var check = app.Db();
        var row = await check.Set<Routine>().SingleAsync(r => r.Id == id, Ct);
        row.Name.Should().Be("Depois");
        row.Active.Should().BeFalse();
        row.UpdatedAt.Should().BeAfter(before);
    }

    [Fact]
    public async Task NewerTombstone_BeatsAnOlderEdit_AndAnOlderTombstoneDoesNotDelete()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var item = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now, [Item(item, CatalogId(0), 0)], name: "Viva")))
        {
        }

        // Lápide mais velha que a edição guardada: ignorada.
        using (var older = await app.PutRoutineAsync(login, id, Body(now.AddMinutes(-1), name: "Viva", deleted: true)))
        {
            (await TrainingApp.JsonAsync(older)).GetProperty("deleted").GetBoolean().Should().BeFalse();
        }

        using (var newer = await app.PutRoutineAsync(login, id, Body(now.AddMinutes(1), name: "Viva", deleted: true)))
        {
            (await TrainingApp.JsonAsync(newer)).GetProperty("deleted").GetBoolean().Should().BeTrue();
        }

        // Edição mais velha que a lápide: não ressuscita.
        using (var edit = await app.PutRoutineAsync(login, id, Body(now.AddSeconds(30), [Item(Guid.CreateVersion7(), CatalogId(1), 0)], name: "Zumbi")))
        {
            (await TrainingApp.JsonAsync(edit)).GetProperty("deleted").GetBoolean().Should().BeTrue();
        }

        await using var db = app.Db();
        var row = await db.Set<Routine>().SingleAsync(r => r.Id == id, Ct);
        row.DeletedAt.Should().NotBeNull();
        row.Name.Should().Be("Viva");
        (await ItemsOfAsync(app, id)).Should().ContainSingle().Which.Id.Should().Be(item, "a lápide não mexe nos itens e a edição velha foi ignorada");
    }

    [Fact]
    public async Task ANewerEdit_ResurrectsATombstonedRoutine()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;
        using (await app.PutRoutineAsync(login, id, Body(now, name: "Vai e volta", deleted: true)))
        {
        }

        using var back = await app.PutRoutineAsync(login, id, Body(now.AddMinutes(1), [Item(Guid.CreateVersion7(), CatalogId(0), 0)], name: "Voltou"));
        var body = await TrainingApp.JsonAsync(back);

        body.GetProperty("deleted").GetBoolean().Should().BeFalse();
        body.GetProperty("items").GetArrayLength().Should().Be(1);
        await using var db = app.Db();
        (await db.Set<Routine>().SingleAsync(r => r.Id == id, Ct)).DeletedAt.Should().BeNull();
    }

    [Fact]
    public async Task DeleteOfARoutineThatNeverArrived_StillLeavesATombstone()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var now = DateTimeOffset.UtcNow;

        using (var tombstone = await app.PutRoutineAsync(login, id, Body(now.AddMinutes(1), deleted: true)))
        {
            tombstone.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var late = await app.PutRoutineAsync(login, id, Body(now));

        (await TrainingApp.JsonAsync(late)).GetProperty("deleted").GetBoolean().Should().BeTrue("a edição atrasada não ressuscita o registro");
        (await ItemsOfAsync(app, id)).Should().BeEmpty();
    }

    [Fact]
    public async Task ClockMoreThan24HoursAhead_Returns422ClientClockAhead()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();

        using var response = await app.PutRoutineAsync(login, id, Body(DateTimeOffset.UtcNow.AddHours(25)));

        response.StatusCode.Should().Be(HttpStatusCode.UnprocessableEntity);
        (await TrainingAssertions.ProblemTypeAsync(response)).Should().EndWith("client-clock-ahead");
        await using var db = app.Db();
        (await db.Set<Routine>().AnyAsync(r => r.Id == id, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task ClockJustUnder24HoursAhead_IsAccepted()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();

        using var response = await app.PutRoutineAsync(login, Guid.CreateVersion7(), Body(DateTimeOffset.UtcNow.AddHours(23)));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }
}
