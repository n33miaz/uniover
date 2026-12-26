using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.IntegrationTests.Shopping;

/// <summary>A chave do produto sem acento: a importação que acha o produto, as chaves já gravadas e a edição de quem ficou com a antiga.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ProductKeyTests(PostgresFixture postgres)
{
    private const string _beforeTheKeys = "20261112152229_AddShoppingV2";

    private static readonly DateTimeOffset _start = new(2026, 11, 1, 10, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("Acucar")]
    [InlineData("A\u00E7\u00FAcar")]
    [InlineData("Ac\u0327u\u0301car")]
    public async Task Import_FindsTheProductOfTheGroup_WhateverTheAccent(string imported)
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var token = (await app.LoginAsync()).AccessToken;
        var owner = new ShoppingClient(app, token);
        var sugar = await owner.NewProductAsync("A\u00E7\u00FAcar");
        var file = JsonSerializer.SerializeToElement(new
        {
            trips = new[]
            {
                new
                {
                    id = Guid.NewGuid(),
                    own = true,
                    status = "CLOSED",
                    startedAt = _start,
                    closedAt = _start.AddHours(1),
                    updatedAt = _start.AddHours(1),
                    paidTotalCents = 500,
                    items = new[] { new { name = imported, quantity = 1, unitPriceCents = 500, @checked = true } },
                },
            },
            hasMore = false,
        });

        using var response = await app.SendAsync(HttpMethod.Post, ShoppingClient.Base + "/import/economize/file", file, token);

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        await using var db = TrainingApp.CreateShoppingContext(app.Database.OwnerConnection);
        (await db.Products.AsNoTracking().SingleAsync(Ct)).Id.Should().Be(sugar);
        (await db.PurchaseItems.AsNoTracking().SingleAsync(Ct)).ProductId.Should().Be(sugar);
    }

    [Fact]
    public async Task Migration_RecomputesTheKeys_AndLeavesTheLosersOfACollisionAsTheyWere()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using var db = TrainingApp.CreateShoppingContext(database.OwnerConnection);
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(_beforeTheKeys, Ct);

        var home = await NewGroupAsync(db);
        var other = await NewGroupAsync(db);
        const string everyLetter = "àáâãäåāăą çćč ď èéêëēėęě ìíîïīį ł ñńň òóôõöøōő ŕř śšş ť ùúûüūůűų ýÿ źżž";
        var letters = await StoreAsync(db, home, everyLetter.ToUpperInvariant(), everyLetter, 0);

        // A chave nova já é de outro produto vivo: ele fica com ela, mesmo sendo o mais novo.
        var accented = await StoreAsync(db, home, "Açúcar", "açúcar", 1);
        var plain = await StoreAsync(db, home, "Acucar", "acucar", 2);

        // Dois chegam à mesma chave: fica com ela o mais antigo.
        var newer = await StoreAsync(db, home, "Pâo", "pâo", 4);
        var older = await StoreAsync(db, home, "Pão", "pão", 3);

        // O apagado não disputa a chave, e o outro grupo tem as suas.
        var removed = await StoreAsync(db, home, "Café", "café", 1, deleted: true);
        var coffee = await StoreAsync(db, home, "Cafê", "cafê", 5);
        var elsewhere = await StoreAsync(db, other, "Açúcar", "açúcar", 6);

        await migrator.MigrateAsync(null, Ct);

        var expected = new Dictionary<Guid, string>
        {
            [letters] = ProductNames.Normalize(everyLetter),
            [accented] = "açúcar",
            [plain] = "acucar",
            [newer] = "pâo",
            [older] = "pao",
            [removed] = "café",
            [coffee] = "cafe",
            [elsewhere] = "acucar",
        };
        (await KeysAsync(db)).Should().BeEquivalentTo(expected);
        (await db.Products.AsNoTracking().SingleAsync(x => x.Id == older, Ct)).Name.Should().Be("Pão", "só a chave muda");

        // Voltar não mexe em nada, e rodar de novo dá no mesmo.
        await migrator.MigrateAsync(_beforeTheKeys, Ct);
        (await KeysAsync(db)).Should().BeEquivalentTo(expected);
        await migrator.MigrateAsync(null, Ct);
        (await KeysAsync(db)).Should().BeEquivalentTo(expected);
    }

    [Fact]
    public async Task AProductLeftWithItsOldKey_IsEditedWithoutLookingForATwin_UntilItsNameChanges()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var owner = new ShoppingClient(app, (await app.LoginAsync()).AccessToken);
        await owner.NewProductAsync("Acucar");
        await using var db = TrainingApp.CreateShoppingContext(app.Database.OwnerConnection);
        var accented = await StoreAsync(db, await owner.GroupIdAsync(), "Açúcar", "açúcar", 0);

        var edited = await ShoppingClient.OkAsync(PutAsync(owner, accented, "Açúcar", "Mercearia"));

        edited.GetProperty("section").GetString().Should().Be("Mercearia");
        (await KeysAsync(db))[accented].Should().Be("açúcar");

        using (var twin = await PutAsync(owner, accented, "AÇÚCAR", "Mercearia"))
        {
            twin.StatusCode.Should().Be(HttpStatusCode.Conflict, "mudar o nome segue a regra de sempre");
        }

        await ShoppingClient.OkAsync(PutAsync(owner, accented, "Açúcar mascavo", "Mercearia"));
        (await KeysAsync(db))[accented].Should().Be("acucar mascavo");
    }

    [Fact]
    public async Task ADeletedProductWithItsOldKey_DoesNotComeBackBesideATwin()
    {
        await using var app = await TrainingApp.StartAsync(postgres);
        var owner = new ShoppingClient(app, (await app.LoginAsync()).AccessToken);
        await owner.NewProductAsync("Café");
        await using var db = TrainingApp.CreateShoppingContext(app.Database.OwnerConnection);
        var removed = await StoreAsync(db, await owner.GroupIdAsync(), "Café", "café", 0, deleted: true);

        using var back = await PutAsync(owner, removed, "Café", "Mercearia");

        back.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    private static Task<HttpResponseMessage> PutAsync(ShoppingClient client, Guid id, string name, string section) =>
        client.WriteAsync(HttpMethod.Put, $"/products/{id}", new() { ["name"] = name, ["section"] = section });

    private static async Task<Dictionary<Guid, string>> KeysAsync(ShoppingDbContext db) =>
        await db.Products.AsNoTracking().ToDictionaryAsync(x => x.Id, x => x.NormalizedName, Ct);

    private static async Task<Guid> NewGroupAsync(ShoppingDbContext db)
    {
        var group = new ShoppingGroup { Id = Guid.NewGuid(), OwnerUserId = Guid.NewGuid(), CreatedAt = _start };
        db.Groups.Add(group);
        await db.SaveChangesAsync(Ct);
        return group.Id;
    }

    /// <summary>Um produto como estava gravado, com a chave dada, criado <paramref name="minute"/> minutos depois do começo.</summary>
    private static async Task<Guid> StoreAsync(ShoppingDbContext db, Guid group, string name, string key, int minute, bool deleted = false)
    {
        var at = _start.AddMinutes(minute);
        var product = new Product
        {
            Id = Guid.NewGuid(),
            GroupId = group,
            Name = name,
            NormalizedName = key,
            CreatedAt = at,
            UpdatedAt = at,
            DeletedAt = deleted ? at : null,
        };
        db.Products.Add(product);
        await db.SaveChangesAsync(Ct);
        return product.Id;
    }
}
