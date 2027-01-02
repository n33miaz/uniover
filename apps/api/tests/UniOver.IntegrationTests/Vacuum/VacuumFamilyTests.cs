using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.PcSharing;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;

namespace UniOver.IntegrationTests.Host.Vacuum;

/// <summary>The robots of a holder in the hands of the family: what they reach, through whose PC, and until when.</summary>
[Collection(PostgresGroup.Name)]
public sealed class VacuumFamilyTests(PostgresFixture postgres)
{
    private const string Module = "module:vacuum";
    private const string Robots = VacuumPcApp.Robots;
    private const string Read = "vacuum.read.v1";
    private const string Command = "vacuum.command.v1";
    private static readonly object Press = new { control = "cleaning", value = true };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>An account with nothing of the vacuum of its own.</summary>
    private static Task<GuestSession> RelativeAsync(VacuumPcApp app, string name = "Bia") =>
        app.Transport.PersonAsync(name, [.. PcSharingApp.Permissions]);

    /// <summary>The household of the holder with this person in it and the share, written as the database has it.</summary>
    /// <param name="robot">The robot; null = everything the holder has.</param>
    /// <param name="also">Another person of the same family, who receives the same.</param>
    private static async Task<Guid> ShareAsync(VacuumPcApp app, GuestSession who, Guid? robot = null, GuestSession? also = null)
    {
        var now = app.App.Time.GetUtcNow();
        var household = Household.Create("Casa", app.Holder.UserId, now);
        await using var db = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        db.Households.Add(household);
        db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, app.Holder.UserId, invitedBy: null, now));
        GuestSession[] people = also is null ? [who] : [who, also];
        foreach (var person in people)
        {
            db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, person.UserId, app.Holder.UserId, now));
            db.HouseholdShares.Add(HouseholdShare.Create(
                household.Id, person.UserId, Module, robot, [ShareScopes.Use], app.Holder.UserId, now));
        }

        await db.SaveChangesAsync(Ct);
        foreach (var person in people)
        {
            app.App.Services.GetRequiredService<AccessGrantsService>().Invalidate(person.UserId);
        }

        return household.Id;
    }

    private static async Task EndAsync(VacuumPcApp app, Guid household, GuestSession who, DateTimeOffset until)
    {
        await using var db = IdentityApp.CreateContext(app.App.Database.OwnerConnection);
        await db.HouseholdMembers.Where(m => m.HouseholdId == household && m.UserId == who.UserId)
            .ExecuteUpdateAsync(set => set.SetProperty(m => m.Until, until), Ct);
        app.App.Services.GetRequiredService<AccessGrantsService>().Invalidate(who.UserId);
    }

    private static async Task<JsonElement[]> ListAsync(VacuumPcApp app, GuestSession who) =>
        [.. (await app.OkAsync(HttpMethod.Get, Robots, who: who)).GetProperty("robots").EnumerateArray()];

    private static (HttpMethod Method, string Url, object? Body)[] HolderRoutes(VacuumPcApp app, string slug) =>
    [
        (HttpMethod.Patch, $"{Robots}/{app.Robot}", new { name = "Outro" }),
        (HttpMethod.Delete, $"{Robots}/{app.Robot}", null),
        (HttpMethod.Post, app.CarriersUrl(), new { agentId = slug }),
        (HttpMethod.Put, app.KeyUrl(slug), new { transferId = Guid.NewGuid(), @sealed = VacuumPcApp.Sealed() }),
        (HttpMethod.Delete, app.CarrierUrl(slug), null),
    ];

    [Fact]
    public async Task Who_received_sees_the_robot_and_commands_it_through_the_pc_of_the_holder()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var bia = await RelativeAsync(app);
        var household = await ShareAsync(app, bia);
        var until = app.App.Time.GetUtcNow().AddHours(1);
        await EndAsync(app, household, bia, until);

        var robot = (await ListAsync(app, bia)).Should().ContainSingle().Subject;
        var state = await app.OkAsync(HttpMethod.Get, app.StateUrl, who: bia);
        var done = await app.OkAsync(HttpMethod.Post, app.CommandsUrl, Press, bia);

        robot.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["id", "name", "owned", "until", "sharedBy"]);
        robot.GetProperty("id").GetGuid().Should().Be(app.Robot);
        robot.GetProperty("owned").GetBoolean().Should().BeFalse();
        robot.GetProperty("until").GetDateTimeOffset().Should().BeCloseTo(until, TimeSpan.FromMilliseconds(1));
        robot.GetProperty("sharedBy").GetGuid().Should().Be(app.Holder.UserId);
        done.GetProperty("outcome").GetString().Should().Be("done");
        pc.Received(Read).Should().ContainSingle();
        pc.Received(Command).Should().ContainSingle();
        string.Join('\n', robot.GetRawText(), state.GetRawText(), done.GetRawText())
            .Should().NotContainAny(pc.Slug, new string('a', 64), VacuumPc.PublicKey, VacuumPcApp.Sealed(), "PC da Sala");

        var own = (await ListAsync(app, app.Holder)).Single();
        own.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["id", "name", "owned", "hash", "carriers"]);
    }

    [Fact]
    public async Task Only_the_robot_that_was_given_is_reached()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var other = await app.AddRobotAsync(app.Holder, 'b');
        var bia = await RelativeAsync(app);
        await ShareAsync(app, bia, app.Robot);

        (await ListAsync(app, bia)).Select(r => r.GetProperty("id").GetGuid()).Should().Equal(app.Robot);
        (await app.StatusAsync(HttpMethod.Get, $"{Robots}/{other}/state", who: bia)).Should().Be(HttpStatusCode.NotFound);
        (await app.StatusAsync(HttpMethod.Post, $"{Robots}/{other}/commands", Press, bia)).Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Every_route_of_the_holder_is_404_to_who_received()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var pc = await app.ReadyPcAsync();
        var bia = await RelativeAsync(app);
        await ShareAsync(app, bia);

        foreach (var (method, url, body) in HolderRoutes(app, pc.Slug))
        {
            (await app.StatusAsync(method, url, body, bia)).Should().Be(HttpStatusCode.NotFound, $"{method} {url}");
        }

        (await app.StatusAsync(HttpMethod.Post, Robots, new { name = "Meu", hash = new string('c', 64) }, bia))
            .Should().Be(HttpStatusCode.Forbidden);
        (await app.CarriersAsync()).Should().Equal((pc.Slug, "ready"));
        (await ListAsync(app, app.Holder)).Single().GetProperty("name").GetString().Should().Be("Sala");
    }

    [Fact]
    public async Task Without_the_permission_of_its_own_an_account_does_not_get_its_robots_back_by_receiving_one()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var caio = await app.PersonAsync("Caio");
        var mine = await app.AddRobotAsync(caio, 'b');
        await app.ExecuteAsync($"DELETE FROM identity.user_grants WHERE user_id = {caio.UserId} AND permission = {Module}");
        await ShareAsync(app, caio);

        (await ListAsync(app, caio)).Select(r => r.GetProperty("id").GetGuid()).Should().Equal(app.Robot);
        (await app.StatusAsync(HttpMethod.Get, $"{Robots}/{mine}/state", who: caio)).Should().Be(HttpStatusCode.NotFound);
        (await app.StatusAsync(HttpMethod.Delete, $"{Robots}/{mine}", who: caio)).Should().Be(HttpStatusCode.NotFound);
        (await app.CountAsync("vacuum.robots")).Should().Be(2);
    }

    [Fact]
    public async Task It_works_one_second_before_the_end_and_does_not_exist_at_the_end()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        await app.ReadyPcAsync();
        // Bia has nothing else of the module; Caio keeps it after the end, by a permission of their own.
        var (bia, caio) = (await RelativeAsync(app), await app.PersonAsync("Caio"));
        var household = await ShareAsync(app, bia, also: caio);
        var until = app.App.Time.GetUtcNow().AddMinutes(2);
        await EndAsync(app, household, bia, until);
        await EndAsync(app, household, caio, until);

        app.App.Time.Advance(until - app.App.Time.GetUtcNow() - TimeSpan.FromSeconds(1));
        (await app.StatusAsync(HttpMethod.Get, app.StateUrl, who: bia)).Should().Be(HttpStatusCode.OK);
        (await app.StatusAsync(HttpMethod.Get, app.StateUrl, who: caio)).Should().Be(HttpStatusCode.OK);

        app.App.Time.Advance(TimeSpan.FromSeconds(1));
        (await app.StatusAsync(HttpMethod.Get, app.StateUrl, who: caio)).Should().Be(HttpStatusCode.NotFound);
        (await app.StatusAsync(HttpMethod.Post, app.CommandsUrl, Press, caio)).Should().Be(HttpStatusCode.NotFound);
        (await ListAsync(app, caio)).Should().BeEmpty();
        // With nothing else received, the account no longer has the module: the route itself refuses.
        (await app.StatusAsync(HttpMethod.Get, app.StateUrl, who: bia)).Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task The_robot_does_not_give_the_pc_and_is_not_given_again()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        await app.ReadyPcAsync();
        var bia = await app.PersonAsync("Bia");
        await ShareAsync(app, bia);

        var family = app.App.Services.GetRequiredService<IFamilyAccess>();
        (await family.ReceivedAsync(bia.UserId, Module, Ct)).Should().ContainSingle();
        (await family.ReceivedAsync(bia.UserId, "module:pc", Ct)).Should().BeEmpty();

        await using var scope = app.App.Services.CreateAsyncScope();
        var things = scope.ServiceProvider.GetServices<IShareableThings>().Single(t => t.ModulePermission == Module);
        (await things.ListAsync(app.Holder.UserId, Ct)).Should().Equal(new ShareableThing(app.Robot, "Sala"));
        (await things.ListAsync(bia.UserId, Ct)).Should().BeEmpty();
    }

    [Fact]
    public async Task With_the_pc_off_who_received_hears_it_at_once()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres);
        var bia = await RelativeAsync(app);
        await ShareAsync(app, bia);

        (await app.RefusalAsync(HttpMethod.Get, app.StateUrl, who: bia))
            .Should().Be((HttpStatusCode.ServiceUnavailable, "agent_offline"));
        (await app.RefusalAsync(HttpMethod.Post, app.CommandsUrl, Press, bia))
            .Should().Be((HttpStatusCode.ServiceUnavailable, "agent_offline"));
    }

    [Fact]
    public async Task With_the_family_off_nothing_is_offered_or_received()
    {
        await using var app = await VacuumPcApp.StartAsync(postgres, ("Modules:Vacuum:Family", "false"));
        var bia = await app.PersonAsync("Bia");
        await ShareAsync(app, bia);

        await using var scope = app.App.Services.CreateAsyncScope();
        scope.ServiceProvider.GetServices<IShareableThings>().Should().NotContain(t => t.ModulePermission == Module);
        (await ListAsync(app, bia)).Should().BeEmpty();
        (await app.StatusAsync(HttpMethod.Get, app.StateUrl, who: bia)).Should().Be(HttpStatusCode.NotFound);
        (await app.StatusAsync(HttpMethod.Post, app.CommandsUrl, Press, bia)).Should().Be(HttpStatusCode.NotFound);
    }
}
