using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Households;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.IntegrationTests.Shopping;

/// <summary>Families that share the shopping list, over HTTP and with a clock the test moves.</summary>
internal sealed class FamilyKit(HouseholdKit kit, CommandCounter counter) : IAsyncDisposable
{
    public const string Module = AccessPermissions.ShoppingModule;

    /// <summary>How long a guest stays in these tests: less than the life of the token of access.</summary>
    public static readonly TimeSpan Stay = TimeSpan.FromMinutes(5);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public HouseholdKit Households { get; } = kit;

    public PasskeyApp App => Households.App;

    public CommandCounter Counter { get; } = counter;

    public static async Task<FamilyKit> StartAsync(
        PostgresFixture postgres, Action<IServiceCollection>? configure = null, params (string Name, string Value)[] settings)
    {
        var counter = new CommandCounter();
        var database = await postgres.CreateMigratedDatabaseAsync(
            IdentityApp.CreateContext, DevicesApp.CreateContext, TvApp.CreateContext, TrainingApp.CreateContext, TrainingApp.CreateShoppingContext);
        return new FamilyKit(
            await HouseholdKit.StartAsync(
                postgres,
                services =>
                {
                    counter.Watch(services);
                    configure?.Invoke(services);
                },
                database,
                settings),
            counter);
    }

    public ShoppingDbContext Db() => TrainingApp.CreateShoppingContext(App.Database.OwnerConnection);

    /// <summary>An account with the module of its own, or with nothing.</summary>
    public async Task<Person> PersonAsync(bool withModule = true)
    {
        var person = await Households.GuestAsync();
        if (withModule)
        {
            await using var db = App.Db();
            db.UserGrants.Add(UserGrant.Create(person.UserId, Module, Guid.NewGuid(), App.Time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        return person;
    }

    /// <summary>The holder gives the list to these people, until an instant or for good. Returns the household.</summary>
    public Task<Guid> GiveAsync(Person holder, TimeSpan? stay, params Person[] people) => GiveItemAsync(holder, item: null, stay, people);

    /// <summary>As <see cref="GiveAsync"/>, naming the list.</summary>
    public async Task<Guid> GiveItemAsync(Person holder, Guid? item, TimeSpan? stay, params Person[] people)
    {
        var now = App.Time.GetUtcNow();
        var household = Household.Create("Casa", holder.UserId, now);
        await using (var db = App.Db())
        {
            db.Households.Add(household);
            db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, holder.UserId, invitedBy: null, now));
            foreach (var person in people)
            {
                var member = HouseholdMember.Create(household.Id, person.UserId, holder.UserId, now);
                member.Set(HouseholdKinds.Family, stay is null ? "forever" : "hours:1", now + stay);
                db.HouseholdMembers.Add(member);
            }

            db.HouseholdShares.Add(HouseholdShare.Create(
                household.Id, userId: null, Module, item, [ShareScopes.Use], holder.UserId, now));
            await db.SaveChangesAsync(Ct);
        }

        var grants = App.Services.GetRequiredService<AccessGrantsService>();
        Array.ForEach(people, p => grants.Invalidate(p.UserId));
        return household.Id;
    }

    /// <summary>Puts a person in the group of another one the old way: a row of <c>shopping.members</c>.</summary>
    public async Task JoinOldWayAsync(Guid groupId, Person person)
    {
        await using var db = Db();
        db.Members.Add(new ShoppingMember { GroupId = groupId, UserId = person.UserId, CreatedAt = App.Time.GetUtcNow() });
        await db.SaveChangesAsync(Ct);
    }

    public Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, Person who, object? body = null) =>
        App.SendAsync(method, ShoppingClient.Base + path, body, who.Token);

    public async Task<(int Status, string? Type)> TryAsync(HttpMethod method, string path, Person who, object? body = null)
    {
        using var response = await SendAsync(method, path, who, body);
        var status = (int)response.StatusCode;
        return (status, status < 400 ? null : TypeOf(await PasskeyApp.JsonAsync(response)));
    }

    public async Task<JsonElement> OkAsync(HttpMethod method, string path, Person who, object? body = null)
    {
        using var response = await SendAsync(method, path, who, body);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(Ct));
        return await PasskeyApp.JsonAsync(response);
    }

    public async Task<Guid> GroupAsync(Person who) => (await OkAsync(HttpMethod.Get, "/group", who)).GetProperty("id").GetGuid();

    /// <param name="holder">Whose list to open; null = the person's own.</param>
    public Task<(int Status, string? Type)> OpenAsync(Person who, Guid? holder) =>
        TryAsync(HttpMethod.Put, "/group/open", who, new { holderId = holder });

    /// <summary>Writes a product made for a list (null: the write does not say which).</summary>
    public Task<(int Status, string? Type)> WriteAsync(Person who, string name, Guid? madeFor) =>
        TryAsync(HttpMethod.Put, $"/products/{Guid.NewGuid()}", who, new { operationId = Guid.NewGuid(), name, groupId = madeFor });

    /// <summary>The names of the products of the list that is open, as a device that starts from zero reads them.</summary>
    public async Task<IReadOnlyList<string>> ProductsAsync(Person who) =>
        [.. (await OkAsync(HttpMethod.Get, "/changes?after=0", who)).GetProperty("items").EnumerateArray()
            .Where(c => c.GetProperty("entityType").GetString() == "product")
            .Select(c => c.GetProperty("payload").GetProperty("name").GetString()!)];

    /// <summary>A person with a list of their own and one product in it.</summary>
    public async Task<(Person Who, Guid Group)> WithListAsync(string product)
    {
        var who = await PersonAsync();
        var group = await GroupAsync(who);
        (await WriteAsync(who, product, group)).Status.Should().Be(200);
        return (who, group);
    }

    private static string? TypeOf(JsonElement problem) =>
        problem.TryGetProperty("type", out var type) ? type.GetString()?.Split('/')[^1] : null;

    public ValueTask DisposeAsync() => Households.DisposeAsync();
}
