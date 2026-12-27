using System.Data.Common;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Identity.Households;

/// <summary>What a person receives from a family: the permissions it brings, its end, and who stops it. The modules here are false ones.</summary>
[Collection(PostgresGroup.Name)]
public sealed class FamilyAccessTests(PostgresFixture postgres)
{
    private const string Tv = AccessPermissions.TvModule;
    private const string Pc = AccessPermissions.PcModule;
    private static readonly string[] Commands = [ShareScopes.Control, ShareScopes.Power, ShareScopes.Launch];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class FakeThings(string module) : IShareableThings
    {
        public string ModulePermission => module;

        public Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyList<ShareableThing>>([]);
    }

    private sealed class Listener : IUserAccessListener
    {
        public List<UserAccessChange> Heard { get; } = [];

        public IEnumerable<Guid> CheckAgain => Heard.Where(c => c.Kind == UserAccessChangeKind.ThingsChanged).Select(c => c.UserId);

        public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
        {
            Heard.Add(change);
            return Task.CompletedTask;
        }
    }

    private sealed class Scene(HouseholdKit kit, CommandCounter counter, Listener listener) : IAsyncDisposable
    {
        public HouseholdKit Kit { get; } = kit;

        public CommandCounter Counter { get; } = counter;

        public Listener Listener { get; } = listener;

        public AccessGrantsService Grants => Kit.App.Services.GetRequiredService<AccessGrantsService>();

        public Task<bool> HasAsync(Person who, string permission) => Grants.HasAsync(who.UserId, permission, Ct);

        public Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(Person who, string module) =>
            Kit.App.Services.GetRequiredService<IFamilyAccess>().ReceivedAsync(who.UserId, module, Ct);

        public async Task<Person> GuestAsync(params string[] permissions)
        {
            var guest = await Kit.GuestAsync();
            await using var db = Kit.App.Db();
            db.UserGrants.AddRange(permissions.Select(p => UserGrant.Create(guest.UserId, p, Guid.NewGuid(), Kit.App.Time.GetUtcNow())));
            await db.SaveChangesAsync(Ct);
            return guest;
        }

        /// <summary>The household of <paramref name="holder"/> with these people in it, written as the database has it.</summary>
        public async Task<Guid> FamilyAsync(Person holder, params Person[] people)
        {
            var now = Kit.App.Time.GetUtcNow();
            var household = Household.Create("Casa", holder.UserId, now);
            await using var db = Kit.App.Db();
            db.Households.Add(household);
            db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, holder.UserId, invitedBy: null, now));
            db.HouseholdMembers.AddRange(people.Select(p => HouseholdMember.Create(household.Id, p.UserId, holder.UserId, now)));
            await db.SaveChangesAsync(Ct);
            return household.Id;
        }

        public async Task ShareAsync(Guid household, Person? with, string module, params string[] scopes)
        {
            await using var db = Kit.App.Db();
            db.HouseholdShares.Add(HouseholdShare.Create(
                household, with?.UserId, module, itemId: null, scopes, Guid.NewGuid(), Kit.App.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        /// <summary>Changes the row of a member behind the application, so what is in memory is dropped here.</summary>
        public async Task MemberAsync(Person who, string kind = HouseholdKinds.Family, DateTimeOffset? until = null, DateTimeOffset? pausedAt = null)
        {
            await using var db = Kit.App.Db();
            await db.HouseholdMembers.Where(m => m.UserId == who.UserId).ExecuteUpdateAsync(
                s => s.SetProperty(m => m.Kind, kind).SetProperty(m => m.Until, until).SetProperty(m => m.PausedAt, pausedAt), Ct);
            Grants.Invalidate(who.UserId);
        }

        public async Task<IReadOnlyList<string>> MeAsync(Person who)
        {
            using var response = await Kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/me", null, who.Token);
            response.EnsureSuccessStatusCode();
            return [.. (await PasskeyApp.JsonAsync(response)).GetProperty("permissions").EnumerateArray().Select(p => p.GetString()!)];
        }

        public async Task<int> StatusAsync(HttpMethod method, string url, Person who, object? body = null)
        {
            using var response = await Kit.App.SendAsync(method, url, body, who.Token);
            return (int)response.StatusCode;
        }

        public ValueTask DisposeAsync() => Kit.DisposeAsync();
    }

    private Task<Scene> StartAsync(params (string Name, string Value)[] settings) => StartAsync([Tv, Pc], database: null, settings);

    private async Task<Scene> StartAsync(string[] modules, TestDatabase? database, params (string Name, string Value)[] settings)
    {
        var (counter, listener) = (new CommandCounter(), new Listener());
        return new Scene(
            await HouseholdKit.StartAsync(
                postgres,
                services =>
                {
                    counter.Watch(services);
                    services.AddSingleton<IUserAccessListener>(listener);
                    foreach (var module in modules)
                    {
                        services.AddScoped<IShareableThings>(_ => new FakeThings(module));
                    }
                },
                database,
                settings),
            counter,
            listener);
    }

    [Fact]
    public async Task WhatIsReceived_BringsItsPermissions_AndIsNeverOnesOwn()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(AccessPermissions.ShoppingModule));
        var family = await scene.FamilyAsync(ana, bia);
        await scene.ShareAsync(family, with: null, Tv, Commands);

        (await scene.MeAsync(bia)).Should().Equal(
            Tv, AccessPermissions.TvControl, AccessPermissions.TvPower, AccessPermissions.TvLaunch, AccessPermissions.ShoppingModule);
        (await scene.StatusAsync(HttpMethod.Get, PasskeyApp.TvControlRoute, bia)).Should().Be(200);
        (await scene.StatusAsync(HttpMethod.Get, PasskeyApp.TvEditShortcutsRoute, bia)).Should().Be(403);
        (await scene.HasAsync(bia, Pc)).Should().BeFalse();

        (await scene.Grants.HasOwnAsync(bia.UserId, Tv, Ct)).Should().BeFalse("it only serves what was received");
        (await scene.Grants.HasOwnAsync(bia.UserId, AccessPermissions.ShoppingModule, Ct)).Should().BeTrue();
        var received = (await scene.ReceivedAsync(bia, Tv)).Should().ContainSingle().Subject;
        (received.HolderId, received.ItemId, received.Until).Should().Be((ana.UserId, null, null));
        received.Scopes.Should().BeEquivalentTo(Commands);
        (await scene.ReceivedAsync(bia, Pc)).Should().BeEmpty();
        (await scene.ReceivedAsync(ana, Tv)).Should().BeEmpty("nobody receives from themselves");
    }

    [Fact]
    public async Task TheEnd_IsExact_AlsoWithTheAnswerInMemory()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(AccessPermissions.ShoppingModule));
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Tv, Commands);
        await scene.MemberAsync(bia, until: scene.Kit.App.Time.GetUtcNow().AddSeconds(10));
        (await scene.HasAsync(bia, Tv)).Should().BeTrue();

        scene.Kit.App.Time.Advance(TimeSpan.FromSeconds(9));
        var commands = await scene.Counter.DuringAsync(async () =>
        {
            (await scene.HasAsync(bia, Tv)).Should().BeTrue("one second is left");
            (await scene.ReceivedAsync(bia, Tv)).Should().ContainSingle();

            scene.Kit.App.Time.Advance(TimeSpan.FromSeconds(1));
            (await scene.HasAsync(bia, Tv)).Should().BeFalse();
            (await scene.HasAsync(bia, AccessPermissions.TvPower)).Should().BeFalse();
            (await scene.ReceivedAsync(bia, Tv)).Should().BeEmpty();
            (await scene.Grants.GetAsync(bia.UserId, Ct)).Should().Equal(AccessPermissions.ShoppingModule);
        });

        commands.Should().BeEmpty("the end is decided on what is in memory");
        scene.Grants.Invalidate(bia.UserId);
        (await scene.HasAsync(bia, Tv)).Should().BeFalse("the reading agrees with the memory");
        (await scene.StatusAsync(HttpMethod.Get, PasskeyApp.TvControlRoute, bia)).Should().Be(403);
    }

    [Fact]
    public async Task ThePermissionsTheLimitsAndWhatIsReceived_AreReadInOneCommand()
    {
        await using var scene = await StartAsync();
        var bia = await scene.GuestAsync(AccessPermissions.ShoppingModule);
        for (var i = 0; i < 3; i++)
        {
            var family = await scene.FamilyAsync(await scene.Kit.PersonAsync("Ana"), bia);
            await scene.ShareAsync(family, with: null, Tv, Commands);
            await scene.ShareAsync(family, bia, Pc, ShareScopes.Control);
        }

        scene.Grants.Invalidate(bia.UserId);
        IReadOnlyList<ReceivedAccess> received = [];
        var read = await scene.Counter.DuringAsync(async () => received = await scene.ReceivedAsync(bia, Tv));
        await scene.MeAsync(bia);
        scene.Grants.Invalidate(bia.UserId);
        var me = await scene.Counter.DuringAsync(() => scene.MeAsync(bia));

        received.Should().HaveCount(3);
        read.Should().ContainSingle();
        me.Should().HaveCount(2, "the account and its permissions, as before");
    }

    [Fact]
    public async Task AnAccountWithItsOwnFamily_ReceivesFromTheOtherTwo()
    {
        await using var scene = await StartAsync();
        var (ana, caio) = (await scene.Kit.PersonAsync("Ana"), await scene.Kit.PersonAsync("Caio"));
        var bia = await scene.GuestAsync(Pc);
        await scene.FamilyAsync(bia);
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Tv, ShareScopes.Control);
        await scene.ShareAsync(await scene.FamilyAsync(caio, bia), with: null, Tv, ShareScopes.Power);

        (await scene.ReceivedAsync(bia, Tv)).Select(r => (r.HolderId, r.Scopes.Single()))
            .Should().BeEquivalentTo([(ana.UserId, ShareScopes.Control), (caio.UserId, ShareScopes.Power)]);
    }

    [Fact]
    public async Task ThePersonTheKindAndThePause_DecideWhatIsReceived()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(AccessPermissions.ShoppingModule));
        var family = await scene.FamilyAsync(ana, bia);
        await scene.ShareAsync(family, with: null, Tv, Commands);
        await scene.ShareAsync(family, with: null, Pc, ShareScopes.Control);
        await scene.ShareAsync(family, bia, Tv);

        (await scene.MeAsync(bia)).Should().Equal(AccessPermissions.ShoppingModule, Pc);
        await scene.MemberAsync(bia, HouseholdKinds.Guest);
        (await scene.MeAsync(bia)).Should().Equal([AccessPermissions.ShoppingModule], "nothing was chosen for the guest");
        await scene.ShareAsync(family, bia, Pc, ShareScopes.Control);
        scene.Grants.Invalidate(bia.UserId);
        (await scene.MeAsync(bia)).Should().Equal(AccessPermissions.ShoppingModule, Pc);
        await scene.MemberAsync(bia, HouseholdKinds.Guest, pausedAt: scene.Kit.App.Time.GetUtcNow());
        (await scene.MeAsync(bia)).Should().Equal(AccessPermissions.ShoppingModule);
    }

    [Fact]
    public async Task WhatWasReceived_IsNotGivenAgain()
    {
        await using var scene = await StartAsync();
        var (ana, bia, caio) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(Pc), await scene.GuestAsync());
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Tv, Commands);
        var second = await scene.FamilyAsync(bia, caio);
        await scene.ShareAsync(second, with: null, Tv, Commands);
        await scene.ShareAsync(second, with: null, Pc, ShareScopes.Control);

        (await scene.HasAsync(bia, Tv)).Should().BeTrue();
        (await scene.MeAsync(caio)).Should().Equal(Pc);
    }

    [Fact]
    public async Task ALimitOfUse_ClosesAReceivedModule_AndTheListOfPeopleDoesNotShowIt()
    {
        // With every module: the minutes come from what the TV and the PC report.
        await using var scene = await StartAsync([Tv, Pc], await postgres.CreateMigratedDatabaseAsync(
            IdentityApp.CreateContext, DevicesApp.CreateContext, TvApp.CreateContext, TrainingApp.CreateContext, TrainingApp.CreateShoppingContext));
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(AccessPermissions.ShoppingModule));
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Tv, Commands);
        (await scene.HasAsync(bia, Tv)).Should().BeTrue();

        async Task<JsonElement> ListedAsync()
        {
            using var response = await scene.Kit.App.SendAsync(HttpMethod.Get, "/api/v1/identity/guests", null, ana.Token);
            return (await PasskeyApp.JsonAsync(response)).EnumerateArray().Single(g => g.GetProperty("id").GetGuid() == bia.UserId);
        }

        var days = Enum.GetNames<DayOfWeek>().Select(d => new { day = d.ToLowerInvariant(), minutes = 0 });
        (await scene.StatusAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{bia.UserId}/limits", ana, new { modules = new[] { new { module = Tv, days } } })).Should().Be(200);

        (await scene.HasAsync(bia, Tv)).Should().BeFalse("zero minutes close the module, whoever gives it");
        (await scene.HasAsync(bia, AccessPermissions.TvControl)).Should().BeFalse();
        (await scene.MeAsync(bia)).Should().Contain(Tv, "the screen explains the limit instead of hiding the module");
        (await ListedAsync()).GetProperty("permissions").EnumerateArray().Select(p => p.GetString())
            .Should().Equal(AccessPermissions.ShoppingModule);
    }

    [Fact]
    public async Task SavingThePermissionsOfAPerson_StoresNothingReceived_AndTellsWhoReceivesFromThem()
    {
        await using var scene = await StartAsync();
        var (ana, bia, caio) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(Tv, AccessPermissions.TvControl), await scene.GuestAsync());
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Pc, ShareScopes.Control);
        await scene.ShareAsync(await scene.FamilyAsync(bia, caio), with: null, Tv, ShareScopes.Control);
        (await scene.HasAsync(caio, Tv)).Should().BeTrue();
        await using (var db = scene.Kit.App.Db())
        {
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                ana.UserId, ana.SessionId, StepUpActions.PermissionsChange, scene.Kit.App.Time.GetUtcNow(), TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        (await scene.StatusAsync(
            HttpMethod.Put, $"/api/v1/identity/guests/{bia.UserId}/permissions", ana,
            new { permissions = new[] { AccessPermissions.ShoppingModule } })).Should().Be(200);

        (await scene.HasAsync(caio, Tv)).Should().BeFalse("losing the module takes it from the family at once");
        scene.Listener.CheckAgain.Should().Equal(caio.UserId);
        (await scene.MeAsync(bia)).Should().Equal(AccessPermissions.ShoppingModule, Pc);
        await using var after = scene.Kit.App.Db();
        (await after.UserGrants.Where(g => g.UserId == bia.UserId).Select(g => g.Permission).ToListAsync(Ct))
            .Should().Equal(AccessPermissions.ShoppingModule);
    }

    [Fact]
    public async Task AHolder_GoesOnGivingWhilePaused_AndStopsWhenTheAccountIsRemoved()
    {
        await using var scene = await StartAsync();
        var (ana, bia, caio) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(Tv, AccessPermissions.TvControl), await scene.GuestAsync());
        await scene.ShareAsync(await scene.FamilyAsync(bia, caio), with: null, Tv, ShareScopes.Control);

        (await scene.StatusAsync(HttpMethod.Post, $"/api/v1/identity/guests/{bia.UserId}/pause", ana)).Should().Be(204);
        scene.Grants.Invalidate(caio.UserId);
        (await scene.HasAsync(caio, Tv)).Should().BeTrue();

        (await scene.StatusAsync(HttpMethod.Post, $"/api/v1/identity/guests/{bia.UserId}/revoke", ana)).Should().Be(204);
        (await scene.HasAsync(caio, Tv)).Should().BeFalse("the family ends with the account");
        scene.Listener.CheckAgain.Should().Contain(caio.UserId);
    }

    [Theory]
    [InlineData("remove")]
    [InlineData("leave")]
    [InlineData("delete")]
    public async Task WhoStopsBeingInTheFamily_LosesItAtOnce_AndComesBackWithNothingOfTheirOwn(string how)
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync());
        var family = await scene.FamilyAsync(ana, bia);
        await scene.ShareAsync(family, with: null, Tv, ShareScopes.Control);
        await scene.ShareAsync(family, bia, Pc, ShareScopes.Control);
        (await scene.MeAsync(bia)).Should().Equal(Tv, AccessPermissions.TvControl, Pc);

        var (method, path, who) = how switch
        {
            "remove" => ("POST", $"/members/{bia.UserId}/remove", ana),
            "leave" => ("POST", "/leave", bia),
            _ => ("DELETE", "", ana),
        };
        (await scene.Kit.StatusAsync(method, path, who)).Should().Be(204);

        (await scene.MeAsync(bia)).Should().BeEmpty();
        scene.Listener.CheckAgain.Should().Contain(bia.UserId);
        if (how != "delete")
        {
            scene.Kit.App.Time.Advance(TimeSpan.FromSeconds(1));
            await scene.Kit.JoinAsync(ana, bia);
            (await scene.MeAsync(bia)).Should().Equal([Tv, AccessPermissions.TvControl], "what was chosen for the person ended with the stay");
        }
    }

    [Fact]
    public async Task HandingTheHouseholdOver_SharesNothingOfTheNewHolder()
    {
        await using var scene = await StartAsync();
        var (ana, bia, caio) = (await scene.Kit.PersonAsync("Ana"), await scene.Kit.PersonAsync("Bia"), await scene.GuestAsync());
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia, caio), with: null, Tv, Commands);
        (await scene.HasAsync(caio, Tv)).Should().BeTrue();

        (await scene.Kit.StatusAsync("POST", "/owner", ana, new { userId = bia.UserId })).Should().Be(204);

        (await scene.HasAsync(caio, Tv)).Should().BeFalse("each person gives only what they chose to give");
        scene.Listener.CheckAgain.Should().Contain(caio.UserId);
    }

    [Fact]
    public async Task AModuleThatDoesNotOfferItsThings_IsNotReceived()
    {
        await using var scene = await StartAsync([Pc], database: null);
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync());
        var family = await scene.FamilyAsync(ana, bia);
        await scene.ShareAsync(family, with: null, Tv, Commands);
        await scene.ShareAsync(family, with: null, Pc, ShareScopes.Control);

        (await scene.MeAsync(bia)).Should().Equal(Pc);
        (await scene.ReceivedAsync(bia, Tv)).Should().BeEmpty();
    }

    [Fact]
    public async Task WithTheOptionOff_NothingIsReceived()
    {
        await using var scene = await StartAsync(("Modules:Identity:Households:Shares", "false"));
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(AccessPermissions.ShoppingModule));
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Tv, Commands);

        (await scene.MeAsync(bia)).Should().Equal(AccessPermissions.ShoppingModule);
        (await scene.ReceivedAsync(bia, Tv)).Should().BeEmpty();
    }

    [Fact]
    public async Task IfTheSharesCannotBeRead_NothingIsReceived_AndTheOwnPermissionsStay()
    {
        await using var scene = await StartAsync();
        var (ana, bia) = (await scene.Kit.PersonAsync("Ana"), await scene.GuestAsync(AccessPermissions.ShoppingModule));
        await scene.ShareAsync(await scene.FamilyAsync(ana, bia), with: null, Tv, Commands);
        await using (var db = scene.Kit.App.Db())
        {
            await db.Database.ExecuteSqlRawAsync("ALTER TABLE identity.household_shares RENAME TO household_shares_away", Ct);
        }

        (await scene.MeAsync(bia)).Should().Equal(AccessPermissions.ShoppingModule);
        (await scene.ReceivedAsync(bia, Tv)).Should().BeEmpty();
    }

    [Fact]
    public async Task TheDatabase_KeepsOneRowForEachShare_AndOneHouseholdForEachHolder()
    {
        await using var scene = await StartAsync();
        var ana = await scene.Kit.PersonAsync("Ana");
        var family = await scene.FamilyAsync(ana);
        await scene.ShareAsync(family, with: null, Tv, ShareScopes.Control);

        var repeated = () => scene.ShareAsync(family, with: null, Tv, ShareScopes.Power);
        var second = () => scene.FamilyAsync(ana);

        (await repeated.Should().ThrowAsync<DbUpdateException>()).WithInnerException<DbException>().Which.SqlState.Should().Be("23505");
        (await second.Should().ThrowAsync<DbUpdateException>()).WithInnerException<DbException>().Which.SqlState.Should().Be("23505");
    }
}
