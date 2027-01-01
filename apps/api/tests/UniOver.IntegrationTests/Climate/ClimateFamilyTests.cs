using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using Microsoft.IdentityModel.JsonWebTokens;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Identity.Households;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Training;
using UniOver.Modules.Climate.Persistence;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Security;
using static UniOver.IntegrationTests.Host.Climate.ClimateKit;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>The units of a holder in the hands of the family and of the guests: what they reach, through whose connection, and until when.</summary>
[Collection(PostgresGroup.Name)]
public sealed class ClimateFamilyTests(PostgresFixture postgres)
{
    private const string Module = "module:climate";
    private const string Shopping = "module:shopping";
    private const string Energy = Base + "/energy";
    private const string Household = HouseholdKit.Route;
    private const string TokenOfBia = "token-de-outra-conta-987";

    private static readonly object PowerOff = new { power = false };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed record Someone(Guid Id, string Bearer);

    /// <summary>The Host with a holder who connected the two units of <see cref="FakeMaker"/>.</summary>
    private sealed class Scene(TrainingApp app, FakeMaker maker, CommandCounter counter, Someone ana) : IAsyncDisposable
    {
        private int _ip = 100;

        public TrainingApp App { get; } = app;

        public FakeMaker Maker { get; } = maker;

        public CommandCounter Counter { get; } = counter;

        /// <summary>Who holds the units.</summary>
        public Someone Ana { get; } = ana;

        public DateTimeOffset Now => App.Time!.GetUtcNow();

        public AccessGrantsService Grants => App.Services.GetRequiredService<AccessGrantsService>();

        /// <summary>An account with only these permissions of its own.</summary>
        public async Task<Someone> PersonAsync(string name, params string[] permissions)
        {
            var guest = await App.NewGuestAsync(name, permissions.Length == 0 ? [Shopping] : permissions, _ip++);
            return new(guest.UserId, guest.Login.AccessToken);
        }

        /// <summary>The household of <paramref name="holder"/> with these people in it, written as the database has it.</summary>
        public async Task<Guid> FamilyAsync(Someone holder, params Someone[] people)
        {
            var household = Modules.Identity.Domain.Household.Create("Casa", holder.Id, Now);
            await using var db = IdentityApp.CreateContext(App.Database.OwnerConnection);
            db.Households.Add(household);
            db.HouseholdMembers.Add(HouseholdMember.Create(household.Id, holder.Id, invitedBy: null, Now));
            db.HouseholdMembers.AddRange(people.Select(p => HouseholdMember.Create(household.Id, p.Id, holder.Id, Now)));
            await db.SaveChangesAsync(Ct);
            return household.Id;
        }

        /// <param name="unit">The unit; null = everything the holder has.</param>
        /// <param name="only">The person it is for; null = the whole family.</param>
        public async Task ShareAsync(Guid household, string? unit = null, Someone? only = null)
        {
            await using var db = IdentityApp.CreateContext(App.Database.OwnerConnection);
            db.HouseholdShares.Add(HouseholdShare.Create(
                household, only?.Id, Module, unit is null ? null : Guid.Parse(unit), [ShareScopes.Use], Ana.Id, Now));
            await db.SaveChangesAsync(Ct);
            await ForgetAsync(db, household);
        }

        /// <summary>Makes the person a guest who stays until this instant.</summary>
        public async Task EndAsync(Guid household, Someone who, DateTimeOffset until)
        {
            await using var db = IdentityApp.CreateContext(App.Database.OwnerConnection);
            await db.HouseholdMembers.Where(m => m.HouseholdId == household && m.UserId == who.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(m => m.Until, until), Ct);
            await ForgetAsync(db, household);
        }

        /// <summary>The rows changed behind the application: what is in memory is dropped here.</summary>
        private async Task ForgetAsync(Modules.Identity.Persistence.IdentityDbContext db, Guid household)
        {
            foreach (var member in await db.HouseholdMembers.Where(m => m.HouseholdId == household).Select(m => m.UserId).ToListAsync(Ct))
            {
                Grants.Invalidate(member);
            }
        }

        public async Task<(int Status, string Text)> SendAsync(HttpMethod method, string url, Someone who, object? body = null)
        {
            using var response = await App.SendAsync(method, url, body, who.Bearer);
            return ((int)response.StatusCode, await TextAsync(response));
        }

        public async Task<int> CommandAsync(Someone who, string unit, object? change = null) =>
            (await SendAsync(HttpMethod.Post, $"{Base}/units/{unit}/state", who, change ?? PowerOff)).Status;

        public async Task<JsonElement> ListAsync(Someone who) => await UnitsAsync(App, who.Bearer);

        public ValueTask DisposeAsync() => App.DisposeAsync();
    }

    private async Task<Scene> StartAsync(FakeMaker? maker = null, DateTimeOffset? at = null)
    {
        maker ??= new FakeMaker();
        var counter = new CommandCounter();
        var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions
        {
            FakeClock = true,
            Start = at,
            // The database of this host has no tables of the TV.
            Extra = new Dictionary<string, string?>(Settings()) { ["Modules:Tv:Family"] = "false" },
            ConfigureServices = services =>
            {
                counter.Watch(services);
                services.ConfigureDbContext<ClimateDbContext>(builder => builder.AddInterceptors(counter));
                services.Configure<HttpClientFactoryOptions>(
                    "climate-maker", http => http.HttpMessageHandlerBuilderActions.Add(builder => builder.PrimaryHandler = maker));
            },
        });
        var login = await app.LoginAsync();
        var ana = new Someone(TrainingApp.UserIdOf(login), login.AccessToken);
        await ConnectedAsync(app, ana.Bearer);
        return new Scene(app, maker, counter, ana);
    }

    private static string[] Names(JsonElement body) =>
        [.. body.GetProperty("units").EnumerateArray().Select(u => u.GetProperty("name").GetString()!)];

    [Fact]
    public async Task Who_received_commands_the_unit_through_the_connection_of_the_holder()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia");
        var family = await scene.FamilyAsync(scene.Ana, bia);
        await scene.ShareAsync(family);
        var until = scene.Now.AddHours(3);
        await scene.EndAsync(family, bia, until);
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        scene.Maker.Calls.Clear();

        var list = await scene.SendAsync(HttpMethod.Get, Base + "/units", bia);
        var command = await scene.SendAsync(HttpMethod.Post, $"{Base}/units/{living}/state", bia, new { target = 22 });

        (list.Status, command.Status).Should().Be((200, 200), command.Text);
        var body = JsonDocument.Parse(list.Text).RootElement;
        body.GetProperty("connection").GetString().Should().Be("ok");
        Names(body).Should().Equal("Sala", "Quarto");
        foreach (var unit in new[] { Unit(body, "Sala"), Unit(body, "Quarto"), JsonDocument.Parse(command.Text).RootElement })
        {
            unit.GetProperty("until").GetDateTimeOffset().Should().Be(until);
            unit.GetProperty("sharedBy").GetGuid().Should().Be(scene.Ana.Id);
        }

        ShouldSend(scene.Maker, """{"temperatureInUnits":{"targetTemperature":22,"unit":"C"}}""");
        scene.Maker.Calls.Should().OnlyContain(c => c.Headers["authorization"] == "Bearer " + Token);

        string.Join('\n', [list.Text, command.Text, .. scene.App.Logs.Lines, .. scene.App.Logs.Scopes])
            .Should().NotContainAny(Token, FakeMaker.LivingId, FakeMaker.BedroomId, ApiKey);
        foreach (var own in (await scene.ListAsync(scene.Ana)).GetProperty("units").EnumerateArray())
        {
            own.TryGetProperty("until", out _).Should().BeFalse("what is one's own has no end");
            own.TryGetProperty("sharedBy", out _).Should().BeFalse();
        }
    }

    [Fact]
    public async Task Only_the_unit_that_was_given_is_reached_and_any_other_does_not_exist()
    {
        await using var scene = await StartAsync();
        var (bia, caio) = (await scene.PersonAsync("Bia"), await scene.PersonAsync("Caio", Module));
        var (living, bedroom) = (await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala"), await IdOfAsync(scene.App, scene.Ana.Bearer, "Quarto"));
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia), living, bia);

        Names(await scene.ListAsync(bia)).Should().Equal("Sala");
        scene.Maker.Calls.Clear();
        foreach (var (who, unit) in new[] { (bia, bedroom), (caio, living), (caio, bedroom) })
        {
            foreach (var (method, path, body) in new (HttpMethod, string, object?)[]
            {
                (HttpMethod.Post, "state", PowerOff), (HttpMethod.Put, "off-timer", new { minutes = 60 }), (HttpMethod.Delete, "off-timer", null),
            })
            {
                var other = await scene.SendAsync(method, $"{Base}/units/{unit}/{path}", who, body);
                var missing = await scene.SendAsync(method, $"{Base}/units/{Guid.NewGuid()}/{path}", who, body);
                (other.Status, missing.Status).Should().Be((404, 404));
                WithoutTrace(other.Text).Should().Be(WithoutTrace(missing.Text));
            }
        }

        scene.Maker.Calls.Should().BeEmpty();

        static string WithoutTrace(string problem) => string.Join(',', JsonDocument.Parse(problem).RootElement.EnumerateObject()
            .Where(p => p.Name is not ("traceId" or "instance")).Select(p => p.ToString()));
    }

    [Fact]
    public async Task The_end_is_exact_also_with_everything_in_memory()
    {
        await using var scene = await StartAsync();
        var (bia, caio) = (await scene.PersonAsync("Bia"), await scene.PersonAsync("Caio", Module));
        var family = await scene.FamilyAsync(scene.Ana, bia, caio);
        await scene.ShareAsync(family);
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        await scene.EndAsync(family, bia, scene.Now.AddSeconds(4));
        await scene.EndAsync(family, caio, scene.Now.AddSeconds(4));
        Names(await scene.ListAsync(caio)).Should().Equal("Sala", "Quarto");

        scene.App.Time!.Advance(TimeSpan.FromSeconds(3));
        (await scene.CommandAsync(bia, living, new { target = 22 })).Should().Be(200, "one second is left");
        (await scene.CommandAsync(caio, living, new { target = 24 })).Should().Be(200);
        Names(await scene.ListAsync(caio)).Should().Equal("Sala", "Quarto");
        scene.Maker.Calls.Clear();

        scene.App.Time.Advance(TimeSpan.FromSeconds(1));
        (await scene.CommandAsync(caio, living)).Should().Be(404);
        Names(await scene.ListAsync(caio)).Should().BeEmpty();
        (await scene.SendAsync(HttpMethod.Post, Base + "/units/off", caio)).Text.Should().Be("""{"units":[]}""");
        JsonDocument.Parse((await scene.SendAsync(HttpMethod.Get, Energy, caio)).Text).RootElement.GetProperty("units").GetArrayLength().Should().Be(0);
        (await scene.CommandAsync(bia, living)).Should().Be(403, "nothing else of the module is left to her");
        scene.Maker.Calls.Should().BeEmpty();
        Names(await scene.ListAsync(scene.Ana)).Should().Equal("Sala", "Quarto");
    }

    [Fact]
    public async Task An_end_that_comes_during_the_request_sends_no_command()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia", Module);
        var family = await scene.FamilyAsync(scene.Ana, bia);
        await scene.ShareAsync(family);
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        scene.App.Time!.Advance(TimeSpan.FromSeconds(6));
        await scene.EndAsync(family, bia, scene.Now.AddSeconds(1));
        scene.Maker.Instead = call =>
        {
            if (call.Path == $"/devices/{FakeMaker.LivingId}/state")
            {
                scene.App.Time.Advance(TimeSpan.FromSeconds(1));
            }

            return null;
        };
        scene.Maker.Calls.Clear();

        (await scene.CommandAsync(bia, living)).Should().Be(404);

        scene.Maker.Calls.Should().Contain(c => c.Path.EndsWith("/state", StringComparison.Ordinal), "the old reading had to be made again");
        scene.Maker.Controls.Should().BeEmpty();
    }

    [Fact]
    public async Task The_connection_and_the_price_of_the_holder_do_not_exist_for_who_received()
    {
        await using var scene = await StartAsync(new FakeEnergy().Maker);
        var bia = await scene.PersonAsync("Bia");
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia));
        (await scene.SendAsync(HttpMethod.Put, Energy + "/price", scene.Ana, new { price = 0.95 })).Status.Should().Be(204);
        scene.Maker.Calls.Clear();

        (await scene.SendAsync(HttpMethod.Put, Base + "/connection", bia, new { token = TokenOfBia, country = "BR" })).Status.Should().Be(404);
        (await scene.SendAsync(HttpMethod.Put, Base + "/connection", bia, new { token = "", country = "?" })).Status.Should().Be(404);
        (await scene.SendAsync(HttpMethod.Delete, Base + "/connection", bia)).Status.Should().Be(404);
        (await scene.SendAsync(HttpMethod.Put, Energy + "/price", bia, new { price = 0.5 })).Status.Should().Be(404);

        scene.Maker.Calls.Should().BeEmpty();
        Names(await scene.ListAsync(scene.Ana)).Should().Equal("Sala", "Quarto");
        JsonDocument.Parse((await scene.SendAsync(HttpMethod.Get, Energy, scene.Ana)).Text).RootElement.GetProperty("price").GetDecimal().Should().Be(0.95m);
    }

    [Fact]
    public async Task What_is_ones_own_comes_first_and_each_unit_goes_through_its_own_connection()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia", Module);
        using (var connected = await ConnectAsync(scene.App, bia.Bearer, TokenOfBia))
        {
            connected.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        var family = await scene.FamilyAsync(scene.Ana, bia);
        await scene.ShareAsync(family, living);

        var units = (await scene.ListAsync(bia)).GetProperty("units").EnumerateArray().ToList();

        units.Select(u => (u.GetProperty("name").GetString(), u.TryGetProperty("sharedBy", out _)))
            .Should().Equal(("Sala", false), ("Quarto", false), ("Sala", true));
        scene.Maker.Calls.Clear();
        (await scene.CommandAsync(bia, units[0].GetProperty("id").GetString()!)).Should().Be(200);
        (await scene.CommandAsync(bia, living)).Should().Be(200);
        scene.Maker.Controls.Select(c => c.Headers["authorization"]).Should().Equal("Bearer " + TokenOfBia, "Bearer " + Token);

        // Without the module of her own, only what was received is left.
        await using (var db = IdentityApp.CreateContext(scene.App.Database.OwnerConnection))
        {
            await db.UserGrants.Where(g => g.UserId == bia.Id).ExecuteDeleteAsync(Ct);
        }

        scene.Grants.Invalidate(bia.Id);
        (await scene.ListAsync(bia)).GetProperty("units").EnumerateArray().Should().ContainSingle()
            .Which.GetProperty("id").GetString().Should().Be(living);
        (await scene.CommandAsync(bia, units[0].GetProperty("id").GetString()!)).Should().Be(404);
    }

    [Fact]
    public async Task Who_is_paused_and_who_leaves_lose_the_access_at_the_next_check()
    {
        await using var scene = await StartAsync();
        var (bia, caio) = (await scene.PersonAsync("Bia", Module), await scene.PersonAsync("Caio", Module));
        var family = await scene.FamilyAsync(scene.Ana, bia, caio);
        await scene.ShareAsync(family);
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        (await scene.CommandAsync(bia, living, new { target = 22 })).Should().Be(200);
        (await scene.CommandAsync(caio, living, new { target = 24 })).Should().Be(200);
        scene.Maker.Calls.Clear();

        (await scene.SendAsync(HttpMethod.Post, $"{Household}/members/{bia.Id}/pause", scene.Ana)).Status.Should().BeOneOf(200, 204);
        (await scene.SendAsync(HttpMethod.Post, $"{Household}/{family}/leave", caio)).Status.Should().BeOneOf(200, 204);

        foreach (var who in new[] { bia, caio })
        {
            (await scene.CommandAsync(who, living)).Should().Be(404);
            Names(await scene.ListAsync(who)).Should().BeEmpty();
        }

        scene.Maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task What_was_received_is_not_given_again()
    {
        await using var scene = await StartAsync();
        var (bia, caio) = (await scene.PersonAsync("Bia"), await scene.PersonAsync("Caio", Module));
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia));
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        var second = await scene.FamilyAsync(bia, caio);
        await scene.ShareAsync(second);
        await scene.ShareAsync(second, living);

        Names(await scene.ListAsync(bia)).Should().Equal("Sala", "Quarto");
        Names(await scene.ListAsync(caio)).Should().BeEmpty();
        (await scene.CommandAsync(caio, living)).Should().Be(404);

        // Not even when the module is stored in her account: the unit is still not hers.
        await using (var db = IdentityApp.CreateContext(scene.App.Database.OwnerConnection))
        {
            db.UserGrants.Add(UserGrant.Create(bia.Id, Module, scene.Ana.Id, scene.Now));
            await db.SaveChangesAsync(Ct);
        }

        scene.Grants.Invalidate(bia.Id);
        scene.Grants.Invalidate(caio.Id);
        Names(await scene.ListAsync(caio)).Should().BeEmpty();
        (await scene.CommandAsync(caio, living)).Should().Be(404);
        using var scope = scene.App.Services.CreateScope();
        var things = scope.ServiceProvider.GetServices<IShareableThings>().Single(t => t.ModulePermission == Module);
        (await things.ListAsync(bia.Id, Ct)).Should().BeEmpty();
    }

    [Fact]
    public async Task The_holder_gives_each_unit_by_the_id_and_the_name_and_nothing_of_somebody_else()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia");
        await scene.FamilyAsync(scene.Ana, bia);
        await using (var db = IdentityApp.CreateContext(scene.App.Database.OwnerConnection))
        {
            var session = Guid.Parse(new JsonWebToken(scene.Ana.Bearer).GetClaim("sid").Value);
            db.StepUpConfirmations.Add(StepUpConfirmation.Create(
                scene.Ana.Id, session, HouseholdKit.ManageAction, scene.Now, TimeSpan.FromMinutes(5)));
            await db.SaveChangesAsync(Ct);
        }

        // Nobody opened the screen since the units were connected: the list finds them by itself.
        var offered = JsonDocument.Parse((await scene.SendAsync(HttpMethod.Get, Household + "/things", scene.Ana)).Text).RootElement
            .EnumerateArray().Single(m => m.GetProperty("module").GetString() == Module);

        offered.GetProperty("scopes").EnumerateArray().Select(s => s.GetString()).Should().Equal("use");
        var things = offered.GetProperty("things").EnumerateArray()
            .ToDictionary(t => t.GetProperty("name").GetString()!, t => t.GetProperty("id").GetString()!);
        things.Keys.Should().BeEquivalentTo("Sala", "Quarto");
        things["Sala"].Should().Be(await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala"));
        offered.GetRawText().Should().NotContain(FakeMaker.LivingId);

        object Shares(string unit) => new { shares = new[] { new { module = Module, itemId = unit, scopes = new[] { "use" } } } };
        (await scene.SendAsync(HttpMethod.Put, Household + "/shares", scene.Ana, Shares(Guid.NewGuid().ToString()))).Status.Should().Be(400);
        (await scene.SendAsync(HttpMethod.Put, Household + "/shares", scene.Ana, Shares(things["Quarto"]))).Status.Should().Be(200);
        Names(await scene.ListAsync(bia)).Should().Equal("Quarto");
    }

    [Fact]
    public async Task With_the_module_off_there_is_nothing_to_give()
    {
        await using var app = await TrainingApp.StartAsync(postgres, new TrainingAppOptions { Extra = TurnedOff });
        using var scope = app.Services.CreateScope();

        scope.ServiceProvider.GetServices<IShareableThings>().Should().NotContain(t => t.ModulePermission == Module);
    }

    [Fact]
    public async Task Turning_all_off_reaches_only_what_was_received()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia");
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia), living);

        var (status, text) = await scene.SendAsync(HttpMethod.Post, Base + "/units/off", bia);

        status.Should().Be(200);
        text.Should().Be($$"""{"units":[{"id":"{{living}}","result":"off"}]}""");
        scene.Maker.Controls.Should().ContainSingle().Which.Path.Should().Be($"/devices/{FakeMaker.LivingId}/control");
        Unit(await scene.ListAsync(scene.Ana), "Quarto").GetProperty("state").GetProperty("power").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task When_one_connection_refuses_turning_all_off_still_answers_for_the_other()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia", Module);
        using (var connected = await ConnectAsync(scene.App, bia.Bearer, TokenOfBia))
        {
            connected.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia));
        await scene.ListAsync(bia);
        scene.App.Time!.Advance(TimeSpan.FromSeconds(6));
        scene.Maker.Instead = call => call.Headers["authorization"] == "Bearer " + Token
            ? FakeMaker.Error("1306", HttpStatusCode.TooManyRequests)
            : null;

        var (status, text) = await scene.SendAsync(HttpMethod.Post, Base + "/units/off", bia);

        status.Should().Be(200, text);
        JsonDocument.Parse(text).RootElement.GetProperty("units").EnumerateArray().Select(u => u.GetProperty("result").GetString())
            .Should().Equal("off", "off", "failed", "failed");
    }

    [Fact]
    public async Task The_limits_of_the_maker_count_for_the_connection_and_not_for_the_person()
    {
        await using var scene = await StartAsync();
        Someone[] people = [scene.Ana, await scene.PersonAsync("Bia"), await scene.PersonAsync("Caio"), await scene.PersonAsync("Duda")];
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, people[1..]));
        scene.Maker.Calls.Clear();

        var lists = await Task.WhenAll(people.Select(scene.ListAsync));

        lists.Should().OnlyContain(l => Names(l).Length == 2);
        scene.Maker.Calls.Should().HaveCount(5, "one list, and the profile and the state of each unit, whoever asks");

        // The maker asked one person for a pause: nobody calls it.
        var living = Unit(lists[0], "Sala").GetProperty("id").GetString()!;
        scene.Maker.Instead = _ => FakeMaker.Error("1306", HttpStatusCode.TooManyRequests);
        (await scene.CommandAsync(people[1], living)).Should().Be(429);
        scene.Maker.Instead = null;
        scene.Maker.Calls.Clear();
        foreach (var who in people)
        {
            (await scene.CommandAsync(who, living)).Should().Be(429);
            (await scene.ListAsync(who)).GetProperty("connection").GetString().Should().Be("busy");
        }

        scene.Maker.Calls.Should().BeEmpty();
    }

    [Fact]
    public async Task A_token_the_maker_refuses_is_a_matter_of_the_holder()
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia");
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia));
        scene.Maker.Instead = _ => FakeMaker.Error("1218", HttpStatusCode.Unauthorized);

        (await scene.ListAsync(bia)).GetProperty("connection").GetString().Should().Be("busy", "she has no token to change");
        (await scene.ListAsync(scene.Ana)).GetProperty("connection").GetString().Should().Be("refused");
    }

    [Fact]
    public async Task The_energy_follows_the_unit()
    {
        var energy = new FakeEnergy();
        energy.Wh[(FakeMaker.LivingId, new DateOnly(2027, 3, 1))] = 250.5m;
        energy.Wh[(FakeMaker.BedroomId, new DateOnly(2027, 3, 1))] = 900;
        await using var scene = await StartAsync(energy.Maker, new DateTimeOffset(2027, 3, 10, 12, 0, 0, TimeSpan.Zero));
        var bia = await scene.PersonAsync("Bia");
        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia), living);
        (await scene.SendAsync(HttpMethod.Put, Energy + "/price", scene.Ana, new { price = 0.95 })).Status.Should().Be(204);

        var body = JsonDocument.Parse((await scene.SendAsync(HttpMethod.Get, Energy, bia)).Text).RootElement;

        var unit = body.GetProperty("units").EnumerateArray().Should().ContainSingle().Subject;
        (unit.GetProperty("id").GetString(), unit.GetProperty("monthWh").GetDecimal()).Should().Be((living, 250.5m));
        body.GetProperty("price").ValueKind.Should().Be(JsonValueKind.Null, "the price is of the holder");
        var asked = energy.Asked.Count;
        JsonDocument.Parse((await scene.SendAsync(HttpMethod.Get, Energy, scene.Ana)).Text).RootElement
            .GetProperty("units").GetArrayLength().Should().Be(2);
        energy.Asked.Should().HaveCount(asked, "the day is asked once for the connection");
    }

    /// <summary>The database is far from the API: a command makes the same trips as before, whoever sends it.</summary>
    [Theory]
    [InlineData(1)]
    [InlineData(5)]
    public async Task A_command_costs_the_same_queries_for_the_holder_and_for_who_received(int families)
    {
        await using var scene = await StartAsync();
        var bia = await scene.PersonAsync("Bia");
        await scene.ShareAsync(await scene.FamilyAsync(scene.Ana, bia));
        for (var i = 1; i < families; i++)
        {
            await scene.ShareAsync(await scene.FamilyAsync(await scene.PersonAsync("Outra", Module), bia));
        }

        var living = await IdOfAsync(scene.App, scene.Ana.Bearer, "Sala");
        foreach (var who in new[] { scene.Ana, bia })
        {
            (await scene.CommandAsync(who, living, new { target = 22 })).Should().Be(200);
            var commands = await scene.Counter.DuringAsync(async () => (await scene.CommandAsync(who, living, new { target = 24 })).Should().Be(200));
            commands.Should().HaveCount(CommandQueries, string.Join(" | ", commands));
        }
    }

    /// <summary>The unit and the connection that opens the token.</summary>
    private const int CommandQueries = 2;
}
