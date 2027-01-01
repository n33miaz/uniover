using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Training.Domain.Routines;
using static UniOver.IntegrationTests.Training.Routines.RoutineHelpers;

namespace UniOver.IntegrationTests.Training.Routines;

public sealed partial class UpsertRoutineTests
{
    [Fact]
    public async Task FiftySimultaneousPuts_WithTheSameKey_LeaveOneRoutine_AndNoServerError()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var key = Guid.NewGuid();
        var body = Body(DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0), Item(Guid.CreateVersion7(), CatalogId(1), 1), Item(Guid.CreateVersion7(), CatalogId(2), 2)]);

        var responses = await Task.WhenAll(Enumerable.Range(0, 50).Select(_ => app.PutRoutineAsync(login, id, body, key)));

        responses.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.OK || r.StatusCode == HttpStatusCode.Conflict);
        responses.Should().Contain(r => r.StatusCode == HttpStatusCode.OK);
        await using var db = app.Db();
        (await db.Set<Routine>().CountAsync(r => r.Id == id, Ct)).Should().Be(1);
        (await ItemsOfAsync(app, id)).Should().HaveCount(3, "o envio repetido nunca duplica item");
    }

    [Fact]
    public async Task FiftySimultaneousPuts_WithFiftyDifferentKeys_LeaveOneRoutine_AndAllSucceed()
    {
        // Sem a chave em comum, o que segura as duplicatas é a unicidade do id e o handler que relê depois de perder.
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var body = Body(DateTimeOffset.UtcNow, [Item(Guid.CreateVersion7(), CatalogId(0), 0), Item(Guid.CreateVersion7(), CatalogId(1), 1)]);

        var responses = await Task.WhenAll(Enumerable.Range(0, 50).Select(_ => app.PutRoutineAsync(login, id, body, Guid.NewGuid())));

        responses.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.OK, "nenhum envio perde: quem perde a corrida relê e conclui");
        await using var db = app.Db();
        (await db.Set<Routine>().CountAsync(r => r.Id == id, Ct)).Should().Be(1);
        (await ItemsOfAsync(app, id)).Should().HaveCount(2);
    }

    [Fact]
    public async Task SimultaneousPutsWithDifferentClocks_EndWithTheNewestWrite_AndItsItems()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();
        var start = DateTimeOffset.UtcNow.AddMinutes(-10);

        var responses = await Task.WhenAll(Enumerable.Range(0, 20).Select(i =>
            app.PutRoutineAsync(login, id, Body(start.AddSeconds(i), [Item(Guid.CreateVersion7(), CatalogId(i), 0)], name: $"Versão {i}"), Guid.NewGuid())));

        responses.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.OK);
        await using var db = app.Db();
        (await db.Set<Routine>().SingleAsync(r => r.Id == id, Ct)).Name.Should().Be("Versão 19", "vale o relógio mais novo, não a ordem de chegada");
        var items = await ItemsOfAsync(app, id);
        items.Should().ContainSingle().Which.ExerciseId.Should().Be(CatalogId(19), "os itens vêm da mesma escrita do cabeçalho");
    }

    [Fact]
    public async Task APutThatMeetsARivalOnEverySave_StillSettles_HoldingTheNewestWrite()
    {
        var race = new RivalOnEverySave("routines");
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { CommandInterceptor = race });
        var login = await app.LoginAsync();
        var id = Guid.CreateVersion7();

        var outcome = await race.RunAsync((at, main) =>
            app.PutRoutineAsync(login, id, Body(at, [Item(Guid.CreateVersion7(), CatalogId(main ? 1 : 0), 0)], name: main ? "Mais nova" : "Rival")));

        await using var db = app.Db();
        var row = await db.Set<Routine>().SingleAsync(Ct);
        row.ClientUpdatedAt.Should().Be(outcome.NewestAt);
        row.Name.Should().Be("Mais nova");
        (await ItemsOfAsync(app, id)).Should().ContainSingle().Which.ExerciseId.Should().Be(CatalogId(1));
    }
}
