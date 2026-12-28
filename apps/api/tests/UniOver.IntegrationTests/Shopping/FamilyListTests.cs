using System.Diagnostics;
using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.IntegrationTests.Identity.Households;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Features;

namespace UniOver.IntegrationTests.Shopping;

/// <summary>The shopping list given to the family: which list opens, for how long, and what stays with who holds it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class FamilyListTests(PostgresFixture postgres)
{
    private const string Changed = ShoppingProblems.MembershipChangedType;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task WhoEnters_SeesTheListOfTheFamily_AndTheirOwnStaysWhole_UntilTheyLeave()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");

        var household = await kit.GiveAsync(ana, stay: null, bia);

        (await kit.GroupAsync(bia)).Should().Be(hers);
        (await kit.ProductsAsync(bia)).Should().Equal("Arroz");
        (await kit.WriteAsync(bia, "Leite", hers)).Status.Should().Be(200);
        (await kit.ProductsAsync(ana)).Should().Equal("Arroz", "Leite");

        // One touch away, whole; and back.
        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await kit.GroupAsync(bia)).Should().Be(own);
        (await kit.ProductsAsync(bia)).Should().Equal("Feijão");
        (await kit.OpenAsync(bia, ana.UserId)).Status.Should().Be(200);
        (await kit.GroupAsync(bia)).Should().Be(hers);

        (await kit.Households.LeaveAsync(bia, household)).Should().BeInRange(200, 204);
        (await kit.GroupAsync(bia)).Should().Be(own);
        (await kit.ProductsAsync(bia)).Should().Equal("Feijão");
        (await kit.ProductsAsync(ana)).Should().Equal("Arroz", "Leite");
    }

    [Fact]
    public async Task TheEnd_IsTheInstantItself_AlsoWithTheAnswerInMemory()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        var caio = await kit.PersonAsync(withModule: false);
        await kit.GiveAsync(ana, FamilyKit.Stay, bia, caio);

        kit.App.Time.Advance(FamilyKit.Stay - TimeSpan.FromSeconds(1));
        (await kit.GroupAsync(bia)).Should().Be(hers);
        (await kit.WriteAsync(caio, "Leite", hers)).Status.Should().Be(200);

        // One second later, well inside the 30 s the permissions stay in memory.
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        (await kit.WriteAsync(bia, "Café", hers)).Should().Be((409, Changed));
        (await kit.GroupAsync(bia)).Should().Be(own);
        (await kit.ProductsAsync(bia)).Should().Equal("Feijão");
        (await kit.TryAsync(HttpMethod.Get, "/group", caio)).Status.Should().Be(403);
        (await kit.WriteAsync(caio, "Café", hers)).Status.Should().Be(403);
        (await kit.ProductsAsync(ana)).Should().Equal("Arroz", "Leite");
    }

    [Theory]
    [InlineData("pause")]
    [InlineData("remove")]
    [InlineData("leave")]
    public async Task WhoIsPausedRemovedOrLeaves_LosesTheListAtTheNextCheck(string how)
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        var caio = await kit.PersonAsync(withModule: false);
        var household = await kit.GiveAsync(ana, stay: null, bia, caio);
        (await kit.GroupAsync(bia)).Should().Be(hers);
        (await kit.GroupAsync(caio)).Should().Be(hers);

        foreach (var person in new[] { bia, caio })
        {
            var status = how switch
            {
                "pause" => await kit.Households.StatusAsync("POST", $"/members/{person.UserId}/pause", ana),
                "remove" => await kit.Households.StatusAsync("POST", $"/members/{person.UserId}/remove", ana),
                _ => await kit.Households.LeaveAsync(person, household),
            };
            status.Should().BeInRange(200, 204);
        }

        (await kit.WriteAsync(bia, "Leite", hers)).Should().Be((409, Changed));
        (await kit.GroupAsync(bia)).Should().Be(own);
        (await kit.TryAsync(HttpMethod.Get, "/changes?after=0", caio)).Status.Should().Be(403);
    }

    [Fact]
    public async Task AWriteQueuedForTheOwnList_LandsInIt_WhileTheReceivedOneIsOpen()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        await kit.GiveAsync(ana, stay: null, bia);
        (await kit.GroupAsync(bia)).Should().Be(hers);

        var queued = new
        {
            operationId = Guid.NewGuid(), kind = OperationKinds.Product, id = Guid.NewGuid(), groupId = own, body = new { name = "Leite" },
        };
        for (var sent = 0; sent < 2; sent++)
        {
            var results = await kit.OkAsync(HttpMethod.Post, "/operations", bia, new { operations = new[] { queued } });
            results[0].GetProperty("status").GetInt32().Should().Be(200, "a lost answer makes the device send it again");
        }

        (await kit.ProductsAsync(ana)).Should().Equal("Arroz");
        (await kit.GroupAsync(bia)).Should().Be(hers, "writing to the own list does not open it");
        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await kit.ProductsAsync(bia)).Should().Equal("Feijão", "Leite");
    }

    [Fact]
    public async Task AWriteMadeForOneList_IsRefusedInAnother_AlsoInABatch()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        await kit.GiveAsync(ana, stay: null, bia);

        (await kit.WriteAsync(bia, "Leite", Guid.NewGuid())).Should().Be((409, Changed));
        (await kit.WriteAsync(bia, "Leite", madeFor: null)).Should().Be((409, Changed), "it does not say which of the lists it was made for");

        object Operation(string name, Guid? group) => new
        {
            operationId = Guid.NewGuid(), kind = OperationKinds.Product, id = Guid.NewGuid(), groupId = group, body = new { name },
        };
        async Task<IReadOnlyList<int>> BatchAsync(params object[] operations) =>
            [.. (await kit.OkAsync(HttpMethod.Post, "/operations", bia, new { operations })).EnumerateArray().Select(r => r.GetProperty("status").GetInt32())];

        (await BatchAsync(Operation("Leite", own), Operation("Café", hers), Operation("Sal", null))).Should().Equal(200, 200, 409);
        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await BatchAsync(Operation("Ovos", own), Operation("Pão", hers))).Should().Equal(200, 409);

        (await kit.ProductsAsync(bia)).Should().Equal("Feijão", "Leite", "Ovos");
        (await kit.ProductsAsync(ana)).Should().Equal("Arroz", "Café");
    }

    [Fact]
    public async Task EveryWriteOfTheList_RefusesAnotherGroup()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, own) = await kit.WithListAsync("Arroz");
        var (id, other) = (Guid.NewGuid(), Guid.NewGuid());

        foreach (var (method, path, fields) in new (HttpMethod, string, Dictionary<string, object?>)[]
        {
            (HttpMethod.Put, $"/products/{id}", new() { ["name"] = "Leite" }),
            (HttpMethod.Put, $"/list-items/{id}", new() { ["productId"] = id, ["quantity"] = 1, ["needed"] = true }),
            (HttpMethod.Post, $"/purchases/{id}/open", new()),
            (HttpMethod.Put, $"/purchases/{id}/budget", new() { ["budget"] = 1 }),
            (HttpMethod.Post, $"/purchases/{id}/close", new() { ["totalPaid"] = 1 }),
            (HttpMethod.Put, $"/purchases/{id}/items/{id}", new() { ["productId"] = id, ["quantity"] = 1, ["picked"] = true }),
            (HttpMethod.Put, $"/group/members/{id}", new() { ["deleted"] = true }),
            (HttpMethod.Post, "/group/leave", new()),
        })
        {
            fields["operationId"] = Guid.NewGuid();
            fields["groupId"] = other;
            (await kit.TryAsync(method, path, ana, fields)).Should().Be((409, Changed), path);
        }

        (await kit.GroupAsync(ana)).Should().Be(own);
    }

    [Fact]
    public async Task AWriteThatWaitedForTheLockBeyondTheEnd_IsRefused()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var bia = await kit.PersonAsync();
        await kit.GiveAsync(ana, FamilyKit.Stay, bia);
        kit.App.Time.Advance(FamilyKit.Stay - TimeSpan.FromSeconds(1));

        await using var db = kit.Db();
        await using var held = await db.Database.BeginTransactionAsync(Ct);
        await ShoppingGroupLocks.LockAsync(db, [hers], Ct);
        var write = kit.WriteAsync(bia, "Leite", hers);
        await WaitForAWaiterAsync(kit);
        kit.App.Time.Advance(TimeSpan.FromSeconds(1));
        await held.RollbackAsync(Ct);

        (await write).Should().Be((409, Changed));
        (await kit.ProductsAsync(ana)).Should().Equal("Arroz");
    }

    [Fact]
    public async Task WhoReceived_ChangesNothingOfTheHolder_AndSeesNobodyElse()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var old = await kit.PersonAsync();
        await kit.JoinOldWayAsync(hers, old);
        var added = Guid.NewGuid();
        await using (var db = kit.Db())
        {
            // The entry of the old member, as the feed of the group tells it.
            db.Operations.Add(new ShoppingOperation { Id = added, GroupId = hers, ActorUserId = ana.UserId, AppliedAt = kit.App.Time.GetUtcNow() });
            db.Changes.Add(new ShoppingChange
            {
                GroupId = hers, OperationId = added, EntityType = ChangeTypes.Member, EntityId = old.UserId, Payload = "{}", OccurredAt = kit.App.Time.GetUtcNow(),
            });
            await db.SaveChangesAsync(Ct);
        }

        var bia = await kit.PersonAsync();
        await kit.GiveAsync(ana, stay: null, bia);

        object Operation(bool deleted) => new { operationId = Guid.NewGuid(), groupId = hers, deleted };
        (await kit.TryAsync(HttpMethod.Put, $"/group/members/{old.UserId}", bia, Operation(true))).Status.Should().Be(403);
        (await kit.TryAsync(HttpMethod.Post, "/group/invites", bia, new { })).Status.Should().Be(403);
        (await kit.TryAsync(HttpMethod.Get, "/group/invites", bia)).Status.Should().Be(403);
        (await kit.TryAsync(HttpMethod.Post, $"/group/invites/{Guid.NewGuid()}/revoke", bia)).Status.Should().Be(403);
        (await kit.TryAsync(HttpMethod.Post, "/group/leave", bia, Operation(false))).Status.Should().Be(404, "it is left in the family");

        (await kit.OkAsync(HttpMethod.Get, "/group", bia)).GetProperty("isOwner").GetBoolean().Should().BeFalse();
        var people = (await kit.OkAsync(HttpMethod.Get, "/group/people", bia)).EnumerateArray()
            .Select(p => (p.GetProperty("userId").GetGuid(), p.GetProperty("isOwner").GetBoolean()));
        people.Should().Equal((ana.UserId, true), (bia.UserId, false));
        foreach (var path in new[] { "/group/members", "/changes?after=0", "/purchases" })
        {
            using var response = await kit.SendAsync(HttpMethod.Get, path, bia);
            response.EnsureSuccessStatusCode();
            (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain(old.UserId.ToString(), path);
        }

        // The holder and the old member still see the group as it is.
        (await kit.OkAsync(HttpMethod.Get, "/group/people", old)).GetArrayLength().Should().Be(2);
        (await kit.OkAsync(HttpMethod.Get, "/changes?after=0", ana)).GetRawText().Should().Contain(old.UserId.ToString());
    }

    [Fact]
    public async Task WhatWasReceived_IsNeverGivenAgain_AndTheListOfSomebodyElse_IsAsOneThatDoesNotExist()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        var (caio, his) = await kit.WithListAsync("Sal");
        await kit.GiveAsync(ana, stay: null, bia);
        await kit.GiveAsync(bia, stay: null, caio);

        (await kit.GroupAsync(bia)).Should().Be(hers);
        (await kit.GroupAsync(caio)).Should().Be(own, "Bia gives only the list that is hers");
        (await kit.OpenAsync(caio, ana.UserId)).Should().Be(await kit.OpenAsync(caio, Guid.NewGuid())).And.Be((404, "not-found"));

        // Who uses the list of somebody else the old way has none to give.
        await using (var db = kit.Db())
        {
            await db.Members.Where(m => m.UserId == bia.UserId).ExecuteDeleteAsync(Ct);
        }

        await kit.JoinOldWayAsync(hers, bia);
        (await kit.GroupAsync(caio)).Should().Be(his);

        using var scope = kit.App.Services.CreateScope();
        var things = scope.ServiceProvider.GetServices<IShareableThings>().Single(t => t.ModulePermission == FamilyKit.Module);
        (await things.ListAsync(ana.UserId, Ct)).Select(t => t.Id).Should().Equal(hers);
        (await things.ListAsync(bia.UserId, Ct)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheChoice_IsStoredOnlyWhenItIsNotTheDefault()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, _) = await kit.WithListAsync("Arroz");
        var bia = await kit.PersonAsync();

        async Task<IReadOnlyList<Guid>> StoredAsync()
        {
            await using var db = kit.Db();
            return await db.OpenLists.Where(o => o.UserId == bia.UserId).Select(o => o.HolderId).ToListAsync(Ct);
        }

        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await StoredAsync()).Should().BeEmpty("without a family the own list is the default");

        await kit.GiveAsync(ana, FamilyKit.Stay, bia);
        (await kit.OpenAsync(bia, ana.UserId)).Status.Should().Be(200);
        (await StoredAsync()).Should().BeEmpty();
        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await kit.OpenAsync(bia, bia.UserId)).Status.Should().Be(200);
        (await StoredAsync()).Should().Equal(bia.UserId);
        (await kit.OpenAsync(bia, ana.UserId)).Status.Should().Be(200);
        (await StoredAsync()).Should().BeEmpty();

        // The end takes the list away from the choice too.
        kit.App.Time.Advance(FamilyKit.Stay);
        (await kit.OpenAsync(bia, ana.UserId)).Status.Should().Be(404);
    }

    [Fact]
    public async Task WhoReceivesTwoLists_ChoosesBetweenThem_AndGoesBackToTheDefaultWhenTheChosenOneEnds()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (caio, his) = await kit.WithListAsync("Sal");
        var (dora, _) = await kit.WithListAsync("Pão");
        var (bia, own) = await kit.WithListAsync("Feijão");
        await kit.GiveAsync(ana, stay: null, bia);
        await kit.GiveItemAsync(caio, his, FamilyKit.Stay, bia);
        await kit.GiveItemAsync(dora, Guid.NewGuid(), stay: null, bia);

        (await kit.GroupAsync(bia)).Should().Be(hers, "the one with no end opens first");
        (await kit.OpenAsync(bia, dora.UserId)).Status.Should().Be(404, "the thing given is not hers any more");
        (await kit.OpenAsync(bia, caio.UserId)).Status.Should().Be(200);
        (await kit.GroupAsync(bia)).Should().Be(his);
        (await kit.ProductsAsync(bia)).Should().Equal("Sal");

        kit.App.Time.Advance(FamilyKit.Stay);
        (await kit.GroupAsync(bia)).Should().Be(hers);
        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await kit.GroupAsync(bia)).Should().Be(own);
    }

    [Fact]
    public async Task WhoHasOnlyWhatWasReceived_ReachesNothingElseOfTheModule()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (dora, _) = await kit.WithListAsync("Sal");
        var caio = await kit.PersonAsync(withModule: false);
        await kit.GiveAsync(ana, stay: null, caio);
        var token = (await kit.OkAsync(HttpMethod.Post, "/group/invites", dora, new { })).GetProperty("token").GetString();

        (await kit.GroupAsync(caio)).Should().Be(hers);
        (await kit.OpenAsync(caio, null)).Status.Should().Be(404);
        (await kit.TryAsync(HttpMethod.Post, "/group/invites/accept", caio, new { token })).Status.Should().Be(403);

        await using var db = kit.Db();
        (await db.Members.AnyAsync(m => m.UserId == caio.UserId, Ct)).Should().BeFalse("no list was created for an account without the module");
    }

    /// <summary>What <c>shopping.members</c> gives today, with and without the family: the same for the three people.</summary>
    [Theory]
    [InlineData("true")]
    [InlineData("false")]
    public async Task TheOldRows_AreReadAsBefore_NobodyLosesNorGains(string family)
    {
        await using var kit = await FamilyKit.StartAsync(postgres, configure: null, ("Modules:Shopping:Family", family));
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var member = await kit.PersonAsync();
        await kit.JoinOldWayAsync(hers, member);
        var (nobody, his) = await kit.WithListAsync("Sal");

        (await kit.GroupAsync(member)).Should().Be(hers);
        (await kit.ProductsAsync(member)).Should().Equal("Arroz");
        (await kit.WriteAsync(member, "Leite", madeFor: null)).Status.Should().Be(200, "the app of before does not name the group");
        (await kit.WriteAsync(ana, "Café", madeFor: null)).Status.Should().Be(200);
        (await kit.OkAsync(HttpMethod.Get, "/group/people", member)).GetArrayLength().Should().Be(2);
        (await kit.OkAsync(HttpMethod.Get, "/group/members", member)).GetArrayLength().Should().Be(2);

        (await kit.GroupAsync(nobody)).Should().Be(his);
        (await kit.ProductsAsync(nobody)).Should().Equal("Sal");
        (await kit.WriteAsync(nobody, "Leite", hers)).Should().Be((409, Changed));

        // Leaving, the old way, gives the person an empty list of their own.
        (await kit.TryAsync(HttpMethod.Post, "/group/leave", member, new { operationId = Guid.NewGuid() })).Status.Should().Be(200);
        (await kit.ProductsAsync(member)).Should().BeEmpty();
        (await kit.ProductsAsync(ana)).Should().Equal("Arroz", "Leite", "Café");
    }

    [Fact]
    public async Task WhoIsInTheGroupTheOldWay_AndReceivesItToo_KeepsWhatTheyHad()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, old) = (await kit.PersonAsync(), await kit.PersonAsync());
        await kit.JoinOldWayAsync(hers, bia);
        await kit.JoinOldWayAsync(hers, old);
        await kit.GiveAsync(ana, FamilyKit.Stay, bia);

        (await kit.GroupAsync(bia)).Should().Be(hers);
        (await kit.OpenAsync(bia, ana.UserId)).Status.Should().Be(200);
        (await kit.OkAsync(HttpMethod.Get, "/group/people", bia)).GetArrayLength().Should().Be(3);

        kit.App.Time.Advance(FamilyKit.Stay);
        (await kit.GroupAsync(bia)).Should().Be(hers);
    }

    private sealed class AskedFamily : IFamilyAccess
    {
        public int Times { get; private set; }

        public Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(Guid userId, string modulePermission, CancellationToken cancellationToken = default)
        {
            Times++;
            return Task.FromResult<IReadOnlyList<ReceivedAccess>>([]);
        }
    }

    [Fact]
    public async Task WithTheSwitchOff_NothingOfTheFamilyIsRead()
    {
        var asked = new AskedFamily();
        await using var kit = await FamilyKit.StartAsync(
            postgres,
            services =>
            {
                services.RemoveAll<IFamilyAccess>();
                services.AddSingleton<IFamilyAccess>(asked);
            },
            ("Modules:Shopping:Family", "false"));
        var (ana, _) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        var caio = await kit.PersonAsync(withModule: false);
        await kit.GiveAsync(ana, stay: null, bia, caio);

        var commands = await kit.Counter.DuringAsync(async () =>
        {
            (await kit.GroupAsync(bia)).Should().Be(own);
            (await kit.ProductsAsync(bia)).Should().Equal("Feijão");
            (await kit.WriteAsync(bia, "Leite", own)).Status.Should().Be(200);
        });

        commands.Should().NotContain(c => c.Contains("open_lists", StringComparison.Ordinal));
        asked.Times.Should().Be(0);
        (await kit.TryAsync(HttpMethod.Get, "/group", caio)).Status.Should().Be(403);
        (await kit.OpenAsync(bia, ana.UserId)).Status.Should().Be(404);
    }

    /// <summary>The commands each route sends to the database once the permissions are in memory: the same with and without a family.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ThePathOfEachRoute_TakesTheSameCommandsAsWithoutTheFamily(bool receives)
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        if (receives)
        {
            await kit.GiveAsync(ana, stay: null, bia);
        }

        var group = receives ? hers : own;
        (await kit.GroupAsync(bia)).Should().Be(group);

        var found = new List<string>();
        async Task CountAsync(string route, int expected, Func<Task> send)
        {
            await send();
            var commands = await kit.Counter.DuringAsync(send);
            if (commands.Count != expected)
            {
                found.Add($"{route}: {commands.Count} em vez de {expected} [{string.Join(" | ", commands)}]");
            }
        }

        foreach (var (path, expected) in new[]
        {
            ("/group", 1), ("/changes?after=0", 1), ("/group/people", 2), ("/group/members", 2), ("/purchases", 3),
        })
        {
            await CountAsync("GET " + path, expected, () => kit.OkAsync(HttpMethod.Get, path, bia));
        }

        await CountAsync("PUT /products", 11, async () => (await kit.WriteAsync(bia, $"Produto {Guid.NewGuid()}", group)).Status.Should().Be(200));

        Assert.True(found.Count == 0, string.Join('\n', found));
    }

    [Fact]
    public async Task PurchasesAreImported_IntoTheOwnListAlsoWhileAReceivedOneIsOpen()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, _) = await kit.WithListAsync("Arroz");
        var owner = await kit.Households.PersonAsync("Dono");
        await kit.GiveAsync(ana, stay: null, owner);

        async Task<int> ImportAsync(string path)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, ShoppingClient.Base + path)
            {
                Content = new StringContent(JsonSerializer.Serialize(new { trips = Array.Empty<object>() }), Encoding.UTF8, "application/json"),
            };
            request.Headers.Authorization = new("Bearer", owner.Token);
            using var response = await kit.App.Client.SendAsync(request, Ct);
            return (int)response.StatusCode;
        }

        (await ImportAsync("/import/economize/file")).Should().Be(200);
    }

    [Fact]
    public async Task TheOwnList_StaysReachableWhileAReceivedOneIsOpen()
    {
        await using var kit = await FamilyKit.StartAsync(postgres);
        var (ana, hers) = await kit.WithListAsync("Arroz");
        var (bia, own) = await kit.WithListAsync("Feijão");
        var old = await kit.PersonAsync();
        await kit.JoinOldWayAsync(own, old);
        (await kit.OkAsync(HttpMethod.Get, "/group/lists", bia)).GetArrayLength().Should().Be(0, "there is nothing to choose");
        await kit.GiveAsync(ana, stay: null, bia);

        async Task<IEnumerable<(Guid?, bool)>> ListsAsync() =>
            (await kit.OkAsync(HttpMethod.Get, "/group/lists", bia)).EnumerateArray()
                .Select(x => (x.GetProperty("holderId").ValueKind == JsonValueKind.Null ? (Guid?)null : x.GetProperty("holderId").GetGuid(),
                    x.GetProperty("open").GetBoolean()));

        (await ListsAsync()).Should().Equal((ana.UserId, true), (null, false));
        var people = (await kit.OkAsync(HttpMethod.Get, "/group/people?own=true", bia)).EnumerateArray().Select(p => p.GetProperty("userId").GetGuid());
        people.Should().Equal(bia.UserId, old.UserId);
        (await kit.TryAsync(HttpMethod.Put, $"/group/members/{old.UserId}", bia, new { operationId = Guid.NewGuid(), deleted = true })).Status.Should().Be(200);
        (await kit.OkAsync(HttpMethod.Get, "/group/people?own=true", bia)).GetArrayLength().Should().Be(1);
        (await kit.GroupAsync(bia)).Should().Be(hers);

        (await kit.OpenAsync(bia, null)).Status.Should().Be(200);
        (await ListsAsync()).Should().Equal((null, true), (ana.UserId, false));
    }

    private static async Task WaitForAWaiterAsync(FamilyKit kit)
    {
        await using var watch = kit.Db();
        var elapsed = Stopwatch.StartNew();
        while (elapsed.Elapsed < TimeSpan.FromSeconds(30))
        {
            var waiting = await watch.Database.SqlQuery<int>(
                $"""
                SELECT count(*)::int AS "Value" FROM pg_stat_activity
                WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                """).SingleAsync(Ct);
            if (waiting > 0)
            {
                return;
            }

            await Task.Delay(20, Ct);
        }

        throw new TimeoutException("No request waited for the lock.");
    }
}
