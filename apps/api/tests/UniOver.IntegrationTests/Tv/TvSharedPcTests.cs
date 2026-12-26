using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>What the classes below share: a PC of one account shared with others, its simulated agent and the routes that connect a TV.</summary>
internal static class TvSharedPc
{
    public const string ListUrl = "/api/v1/tv/config/agent";
    public const string NearbyUrl = "/api/v1/tv/tvs/nearby";
    public const string SelectUrl = "/api/v1/tv/tvs/nearby/select";
    public const string PairUrl = "/api/v1/tv/pair";
    public const string UnknownPc = "pc-que-nao-existe";
    public const string FoundTv = "a1b2c3d4e5f60718";
    public const string InUseTitle = "O agente já controla outra TV.";

    /// <summary>A connector that can look for TVs and points at none.</summary>
    public static readonly string[] Free = ["tv.discovery.v1", "tv.select.v1", "tv.pair.v1"];

    /// <summary>The same connector with a TV of its own.</summary>
    public static readonly string[] Driving = ["tv.remote", "tv.kind.android", .. Free];

    private static readonly string[] _permissions = ["module:tv", "tv:control", "module:pc"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(FakeAgent.Patience, Ct);

    public static Task<GuestSession> PersonAsync(TvApp app, string label, int ip) => app.NewGuestAsync(label, _permissions, ip);

    /// <summary>Shares the PC with the account as accepting a link leaves it; the links themselves have their own tests.</summary>
    public static async Task ShareAsync(TvApp app, PairedAgent pc, Guid userId)
    {
        await using var db = DevicesApp.CreateContext(app.Database.OwnerConnection);
        var owner = await db.Agents.Where(a => a.Id == pc.Id).Select(a => a.PairedBy).SingleAsync(Ct);
        db.PcMembers.Add(PcMember.Create(pc.Id, userId, PcMemberScopes.Control, owner, DateTimeOffset.UtcNow));
        await db.SaveChangesAsync(Ct);
    }

    public static async Task EndShareAsync(TvApp app, PairedAgent pc, Guid userId)
    {
        await using var db = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await db.PcMembers.Where(m => m.AgentId == pc.Id && m.UserId == userId)
            .ExecuteUpdateAsync(set => set.SetProperty(m => m.RemovedAt, DateTimeOffset.UtcNow), Ct);
    }

    public static async Task ResumeShareAsync(TvApp app, PairedAgent pc, Guid userId)
    {
        await using var db = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await db.PcMembers.IgnoreQueryFilters().Where(m => m.AgentId == pc.Id && m.UserId == userId)
            .ExecuteUpdateAsync(set => set.SetProperty(m => m.RemovedAt, (DateTimeOffset?)null), Ct);
    }

    public static async Task<FakeAgent> ConnectAsync(TvApp app, PairedAgent pc, params string[] capabilities)
    {
        var agent = await app.ConnectAsync(pc);
        await agent.SendHelloAsync("2.0.0", capabilities);
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(pc.Slug) is { HelloAt: not null } info && info.Capabilities.SequenceEqual(capabilities), "hello");
        return agent;
    }

    public static async Task<JsonElement?> ListedAsync(TvApp app, string slug, string bearer, string url = ListUrl)
    {
        using var response = await app.GetAsync(url, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var items = (await TvApp.JsonAsync(response)).GetProperty("agents").EnumerateArray();
        return items.Where(a => a.GetProperty("slug").GetString() == slug).Select(a => (JsonElement?)a).SingleOrDefault();
    }

    public static async Task ShouldBeListedAsync(TvApp app, string slug, string bearer, bool shared, bool inUse, Guid? tvId)
    {
        var item = (await ListedAsync(app, slug, bearer))!.Value;
        item.GetProperty("shared").GetBoolean().Should().Be(shared);
        item.GetProperty("inUse").GetBoolean().Should().Be(inUse);
        var tv = item.GetProperty("tvId");
        (tv.ValueKind == JsonValueKind.Null ? (Guid?)null : tv.GetGuid()).Should().Be(tvId);
    }

    public static Task<HttpResponseMessage> SearchAsync(TvApp app, string slug, string bearer) =>
        Within(app.GetAsync($"{NearbyUrl}?agent={slug}", bearer));

    public static Task<HttpResponseMessage> SelectAsync(TvApp app, string slug, string bearer) =>
        Within(app.PostAsync(SelectUrl, new { agentSlug = slug, tvId = FoundTv }, bearer));

    public static Task<HttpResponseMessage> CreateAsync(TvApp app, string slug, string bearer) =>
        Within(app.PostAsync(TvRouteOwnership.TvsUrl, new { agentSlug = slug, name = "TV da Varanda" }, bearer));

    /// <summary>The agent answers a search with one TV.</summary>
    public static async Task AnswerSearchAsync(FakeAgent agent, bool controlled = false)
    {
        var command = await Within(TvApp.NextCommandAsync(agent));
        command.GetProperty("type").GetString().Should().Be("tv.discover.v1");
        await agent.SendTextAsync(agent.Envelope(
            "tv.discovery.v1",
            new JsonObject
            {
                ["requestId"] = command.GetProperty("body").GetProperty("requestId").GetGuid(),
                ["tvs"] = new JsonArray(new JsonObject { ["id"] = FoundTv, ["kind"] = "android", ["name"] = "Varanda", ["controlled"] = controlled }),
                ["at"] = "2026-12-26T12:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
        await TvApp.ReplyAsync(agent, command);
    }

    public static async Task AnswerAsync(FakeAgent agent, string type, JsonObject? result = null)
    {
        var command = await Within(TvApp.NextCommandAsync(agent));
        command.GetProperty("type").GetString().Should().Be(type);
        await TvApp.ReplyAsync(agent, command, result);
    }

    public static async Task ShouldBeInUseAsync(Task<HttpResponseMessage> request, string? why = null)
    {
        using var response = await request;
        response.StatusCode.Should().Be(HttpStatusCode.Conflict, why);
        (await TvApp.JsonAsync(response)).GetProperty("title").GetString().Should().Be(InUseTitle, why);
    }

    /// <summary>The member points the free PC at a TV; the connector restarts with it.</summary>
    public static async Task<FakeAgent> PointAsync(TvApp app, PairedAgent pc, FakeAgent agent, string bearer)
    {
        var select = SelectAsync(app, pc.Slug, bearer);
        await AnswerAsync(agent, "tv.select.v1");
        using (var response = await select)
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("ok");
        }

        await agent.DisposeAsync();
        await TvApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug)?.Connected == false, "the connector restarts");
        return await ConnectAsync(app, pc, Driving);
    }

    /// <summary>The administrator looks for TVs on its PC: that is the first command the agent sees, so nothing refused before was sent.</summary>
    public static async Task NothingReachedAsync(TvApp app, FakeAgent agent, string slug)
    {
        var probe = app.GetAsync($"{NearbyUrl}?agent={slug}");
        await AnswerAsync(agent, "tv.discover.v1", TvApp.Failed("probe"));
        (await Within(probe)).Dispose();
        await using var db = app.Db();
        var administrator = await TvRouteOwnership.AdministratorIdAsync(app);
        (await db.CommandAudit.AnyAsync(a => a.AgentId == slug && a.UserId != administrator, Ct)).Should().BeFalse();
    }

    public static async Task<Guid> TvOnAsync(TvApp app, string slug)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.AgentSlug == slug).Select(t => t.Id).SingleAsync(Ct);
    }

    public static TvAppOptions Off() => new()
    {
        ConfigureServices = services => services.PostConfigure<TvModuleOptions>(o => o.OfferSharedPcs = false),
    };
}

/// <summary>Which PCs an account is offered and what the refusals say (ADR 0043, step a; ADR 0050, item 4).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvSharedPcAccessTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task ShouldAnswerAsUnknownAsync(TvApp app, string slug, string bearer)
    {
        (await TvSharedPc.ListedAsync(app, slug, bearer)).Should().BeNull();
        Func<string, Task<HttpResponseMessage>>[] routes =
        [
            pc => TvSharedPc.SearchAsync(app, pc, bearer),
            pc => TvSharedPc.SelectAsync(app, pc, bearer),
            pc => TvSharedPc.CreateAsync(app, pc, bearer),
        ];
        foreach (var route in routes)
        {
            using var actual = await route(slug);
            using var expected = await route(TvSharedPc.UnknownPc);
            actual.StatusCode.Should().Be(expected.StatusCode);
            ((int)actual.StatusCode).Should().BeOneOf(400, 404);
            (await TvRouteOwnership.BodyAsync(actual)).Should().Be(await TvRouteOwnership.BodyAsync(expected));
        }
    }

    [Fact]
    public async Task ThePort_AnswersTheActivePcsSharedWithTheAccount_ReadOnEveryCall()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 11);
        var pc = await app.PairAsync("PC da Varanda");
        await app.PairAsync("PC do Quarto");

        (await SharedAsync(person.UserId)).Should().BeEmpty();
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        (await SharedAsync(person.UserId)).Should().Equal(new AgentListing(pc.Slug, "PC da Varanda", "windows", Revoked: false));
        (await SharedAsync(await TvRouteOwnership.AdministratorIdAsync(app))).Should().BeEmpty("the PC is its own");

        await TvSharedPc.EndShareAsync(app, pc, person.UserId);
        (await SharedAsync(person.UserId)).Should().BeEmpty();

        async Task<IReadOnlyList<AgentListing>> SharedAsync(Guid userId)
        {
            await using var scope = app.Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<IAgentDirectory>().ListActiveSharedWithAsync(userId, Ct);
        }
    }

    [Fact]
    public async Task ThePort_LeavesOutARemovedPc_AndAnAccountWithoutThePcModule()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 12);
        var withoutPcs = await app.NewGuestAsync("Primo", ["module:tv", "tv:control"], 13);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await TvSharedPc.ShareAsync(app, pc, withoutPcs.UserId);

        (await TvSharedPc.ListedAsync(app, pc.Slug, person.Login.AccessToken)).Should().NotBeNull();
        (await TvSharedPc.ListedAsync(app, pc.Slug, withoutPcs.Login.AccessToken)).Should().BeNull();

        await app.ExecuteSqlAsync($"UPDATE devices.agents SET revoked_at = now() WHERE slug = '{pc.Slug}'");
        await ShouldAnswerAsUnknownAsync(app, pc.Slug, person.Login.AccessToken);
    }

    [Theory]
    [InlineData(false, 14)]
    [InlineData(true, 15)]
    public async Task NoShare_AndAShareThatEnded_AnswerAsAnUnknownPc_AndNothingReachesTheAgent(bool ended, int ip)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", ip);
        var pc = await app.PairAsync("PC da Varanda");
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        if (ended)
        {
            await TvSharedPc.ShareAsync(app, pc, person.UserId);
            (await TvSharedPc.ListedAsync(app, pc.Slug, person.Login.AccessToken)).Should().NotBeNull();
            await TvSharedPc.EndShareAsync(app, pc, person.UserId);
        }

        await ShouldAnswerAsUnknownAsync(app, pc.Slug, person.Login.AccessToken);
        await TvSharedPc.NothingReachedAsync(app, agent, pc.Slug);
    }

    [Fact]
    public async Task AShareOfOnePc_OpensNoOther()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 16);
        var pc = await app.PairAsync("PC da Varanda");
        var other = await app.PairAsync("PC do Quarto");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, other, TvSharedPc.Free);

        (await TvSharedPc.ListedAsync(app, pc.Slug, person.Login.AccessToken)).Should().NotBeNull();
        await ShouldAnswerAsUnknownAsync(app, other.Slug, person.Login.AccessToken);
        await TvSharedPc.NothingReachedAsync(app, agent, other.Slug);
    }

    [Fact]
    public async Task TheList_SaysWhichPcsAreSharedAndInUse_AndNothingAboutATvTheAccountDoesNotSee()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 17);
        var bearer = person.Login.AccessToken;
        var own = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC da Prima");
        var free = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, free, person.UserId);
        await TvSharedPc.ShareAsync(app, app.Agent, person.UserId);
        await app.ExecuteSqlAsync("UPDATE tv.tvs SET name = 'Nome que nao sai'");
        await using var agent = await TvSharedPc.ConnectAsync(app, free, TvSharedPc.Free);

        await TvSharedPc.ShouldBeListedAsync(app, own.Slug, bearer, shared: false, inUse: false, tvId: null);
        await TvSharedPc.ShouldBeListedAsync(app, free.Slug, bearer, shared: true, inUse: false, tvId: null);
        await TvSharedPc.ShouldBeListedAsync(app, app.Agent.Slug, bearer, shared: true, inUse: true, tvId: null);
        using (var response = await app.GetAsync(TvSharedPc.ListUrl, bearer))
        {
            (await response.Content.ReadAsStringAsync(Ct)).Should().NotContain("Nome que nao sai");
        }

        var house = await TvRouteOwnership.HouseTvAsync(app);
        await TvRouteOwnership.ShareAsync(app, house, person.UserId);
        await TvSharedPc.ShouldBeListedAsync(app, app.Agent.Slug, bearer, shared: true, inUse: true, tvId: house);
        await TvSharedPc.ShouldBeListedAsync(app, app.Agent.Slug, "", shared: false, inUse: true, tvId: house);
    }

    [Fact]
    public async Task TheConfigurationOfTheAdministrator_ListsThePcsSharedWithIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 18);
        var pc = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC da Prima");
        await TvSharedPc.ShareAsync(app, pc, await TvRouteOwnership.AdministratorIdAsync(app));

        var shared = (await TvSharedPc.ListedAsync(app, pc.Slug, "", "/api/v1/tv/config"))!.Value;
        var own = (await TvSharedPc.ListedAsync(app, app.Agent.Slug, "", "/api/v1/tv/config"))!.Value;

        shared.GetProperty("shared").GetBoolean().Should().BeTrue();
        shared.GetProperty("inUse").GetBoolean().Should().BeTrue("the PC is off and nothing tells whether it drives a TV");
        own.GetProperty("shared").GetBoolean().Should().BeFalse();
        own.GetProperty("inUse").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task TheAutomaticChoice_NeverPicksASharedPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 19);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);

        using (var response = await TvSharedPc.Within(app.GetAsync(TvSharedPc.NearbyUrl, person.Login.AccessToken)))
        {
            (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("offline");
        }

        await TvSharedPc.NothingReachedAsync(app, agent, pc.Slug);
    }

    [Fact]
    public async Task WithTheOptionOff_ASharedPcIsNeitherListedNorAccepted()
    {
        await using var app = await TvApp.StartAsync(postgres, TvSharedPc.Off());
        var person = await TvSharedPc.PersonAsync(app, "Prima", 20);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        await ShouldAnswerAsUnknownAsync(app, pc.Slug, person.Login.AccessToken);
        await TvSharedPc.NothingReachedAsync(app, agent, pc.Slug);
        await TvSharedPc.ShouldBeListedAsync(app, pc.Slug, "", shared: false, inUse: false, tvId: null);
    }
}

/// <summary>A shared PC that drives a TV, or that may, is refused to a member before anything is sent to it.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvSharedPcInUseTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task ThreeRoutesRefuseAsync(TvApp app, string slug, string bearer)
    {
        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SearchAsync(app, slug, bearer), "search");
        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SelectAsync(app, slug, bearer), "select");
        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.CreateAsync(app, slug, bearer), "create");
    }

    [Fact]
    public async Task APcWithATv_RefusesTheFourRoutes_AndTheAgentReceivesNothing()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 21);
        var bearer = person.Login.AccessToken;
        await TvSharedPc.ShareAsync(app, app.Agent, person.UserId);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        await TvRouteOwnership.ShareAsync(app, house, person.UserId);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        // The connector does not say it drives a TV: the saved TV is enough.
        await using var agent = await TvSharedPc.ConnectAsync(app, app.Agent, TvSharedPc.Free);

        await ThreeRoutesRefuseAsync(app, app.Agent.Slug, bearer);
        await TvSharedPc.ShouldBeInUseAsync(app.PostAsync($"{TvSharedPc.PairUrl}?tvId={house}", new { }, bearer), "pair");

        await TvSharedPc.NothingReachedAsync(app, agent, app.Agent.Slug);
        (await TvSharedPc.TvOnAsync(app, app.Agent.Slug)).Should().Be(house);
    }

    [Theory]
    [InlineData("driving", 22)]
    [InlineData("offline", 23)]
    [InlineData("no-hello", 24)]
    public async Task APcWithoutASavedTv_ThatDrivesOne_OrCannotTell_IsInUse(string connector, int ip)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", ip);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await using var agent = connector switch
        {
            "driving" => await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Driving),
            "no-hello" => await app.ConnectAsync(pc),
            _ => null,
        };
        if (agent is not null)
        {
            await TvApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug)?.Connected == true, "connected");
        }

        await TvSharedPc.ShouldBeListedAsync(app, pc.Slug, person.Login.AccessToken, shared: true, inUse: true, tvId: null);
        await ThreeRoutesRefuseAsync(app, pc.Slug, person.Login.AccessToken);
        if (connector == "driving")
        {
            await TvSharedPc.NothingReachedAsync(app, agent!, pc.Slug);
        }
    }

    [Fact]
    public async Task ASearchThatFindsTheTvOfThePc_IsRefused_AndSoIsTheChoiceAfterIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 25);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);

        var search = TvSharedPc.SearchAsync(app, pc.Slug, person.Login.AccessToken);
        await TvSharedPc.AnswerSearchAsync(agent, controlled: true);

        await TvSharedPc.ShouldBeInUseAsync(search);
        await ThreeRoutesRefuseAsync(app, pc.Slug, person.Login.AccessToken);
    }

    [Fact]
    public async Task ATvConnectedAfterTheSearch_RefusesTheChoice()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await TvSharedPc.PersonAsync(app, "Prima", 26);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);
        var search = TvSharedPc.SearchAsync(app, pc.Slug, person.Login.AccessToken);
        await TvSharedPc.AnswerSearchAsync(agent);
        (await search).StatusCode.Should().Be(HttpStatusCode.OK);

        await using (var db = app.Db())
        {
            db.Tvs.Add(ConfiguredTv.Create("TV", pc.Slug, isDefault: false, Guid.NewGuid(), DateTimeOffset.UtcNow));
            await db.SaveChangesAsync(Ct);
        }

        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SelectAsync(app, pc.Slug, person.Login.AccessToken));
    }

    [Fact]
    public async Task WhileOneMemberChooses_AnotherIsRefused_AndTheOwnerOfThePcIsNot()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var first = await TvSharedPc.PersonAsync(app, "Prima", 27);
        var second = await TvSharedPc.PersonAsync(app, "Primo", 28);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, first.UserId);
        await TvSharedPc.ShareAsync(app, pc, second.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);

        var choosing = TvSharedPc.SelectAsync(app, pc.Slug, first.Login.AccessToken);
        var command = await TvSharedPc.Within(TvApp.NextCommandAsync(agent));
        await ThreeRoutesRefuseAsync(app, pc.Slug, second.Login.AccessToken);
        await TvSharedPc.ShouldBeListedAsync(app, pc.Slug, second.Login.AccessToken, shared: true, inUse: true, tvId: null);
        await TvApp.ReplyAsync(agent, command);
        (await choosing).Dispose();

        // The owner chooses again: the PC is no longer held for the member, and the connector now drives a TV.
        var owner = TvSharedPc.SelectAsync(app, pc.Slug, "");
        await TvSharedPc.AnswerAsync(agent, "tv.select.v1");
        (await owner).StatusCode.Should().Be(HttpStatusCode.OK);
        await ThreeRoutesRefuseAsync(app, pc.Slug, first.Login.AccessToken);
    }

    [Fact]
    public async Task AChoiceTheConnectorRefused_LeavesThePcFree()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var first = await TvSharedPc.PersonAsync(app, "Prima", 29);
        var second = await TvSharedPc.PersonAsync(app, "Primo", 30);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, first.UserId);
        await TvSharedPc.ShareAsync(app, pc, second.UserId);
        await using var agent = await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free);

        var choosing = TvSharedPc.SelectAsync(app, pc.Slug, first.Login.AccessToken);
        await TvSharedPc.AnswerAsync(agent, "tv.select.v1", TvApp.Failed("tv_not_found"));
        (await TvApp.JsonAsync(await choosing)).GetProperty("status").GetString().Should().Be("not_found");

        await TvSharedPc.ShouldBeListedAsync(app, pc.Slug, second.Login.AccessToken, shared: true, inUse: false, tvId: null);
    }
}

/// <summary>A member connects a TV through a free shared PC, and the TV belongs to the account of the PC.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvSharedPcConnectTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<(GuestSession Person, PairedAgent Pc, FakeAgent Agent)> FreePcAsync(TvApp app, int ip)
    {
        var person = await TvSharedPc.PersonAsync(app, "Prima", ip);
        var pc = await app.PairAsync("PC da Varanda");
        await TvSharedPc.ShareAsync(app, pc, person.UserId);
        return (person, pc, await TvSharedPc.ConnectAsync(app, pc, TvSharedPc.Free));
    }

    private static async Task<Guid> ConnectTvAsync(TvApp app, GuestSession person, PairedAgent pc)
    {
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        using var created = await TvSharedPc.CreateAsync(app, pc.Slug, person.Login.AccessToken);
        created.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(created)).GetProperty("id").GetGuid();
    }

    [Fact]
    public async Task AFreePc_WorksFromTheSearchToThePairing_AndTheTvBelongsToTheAccountOfThePc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (person, pc, connected) = await FreePcAsync(app, 31);
        var bearer = person.Login.AccessToken;

        var search = TvSharedPc.SearchAsync(app, pc.Slug, bearer);
        await TvSharedPc.AnswerSearchAsync(connected);
        (await search).StatusCode.Should().Be(HttpStatusCode.OK);
        await using var agent = await TvSharedPc.PointAsync(app, pc, connected, bearer);

        // The connector now drives the TV this member chose: for them the PC is still free, and the search shows the TV as its own.
        await TvSharedPc.ShouldBeListedAsync(app, pc.Slug, bearer, shared: true, inUse: false, tvId: null);
        search = TvSharedPc.SearchAsync(app, pc.Slug, bearer);
        await TvSharedPc.AnswerSearchAsync(agent, controlled: true);
        (await search).StatusCode.Should().Be(HttpStatusCode.OK);

        using (var unconfirmed = await TvSharedPc.CreateAsync(app, pc.Slug, bearer))
        {
            await TvRouteOwnership.ShouldAskForAsync(unconfirmed, TvRouteOwnership.PasswordAction);
        }

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        using var created = await TvSharedPc.CreateAsync(app, pc.Slug, bearer);
        created.StatusCode.Should().Be(HttpStatusCode.OK);
        var tv = await TvApp.JsonAsync(created);
        tv.GetProperty("isOwner").GetBoolean().Should().BeFalse();
        tv.GetProperty("agentSlug").ValueKind.Should().Be(JsonValueKind.Null);
        var id = tv.GetProperty("id").GetGuid();

        var pair = app.PostAsync($"{TvSharedPc.PairUrl}?tvId={id}", new { }, bearer);
        await TvSharedPc.AnswerAsync(agent, "tv.pair.v1");
        (await TvSharedPc.Within(pair)).StatusCode.Should().Be(HttpStatusCode.OK);

        var row = (await TvRouteOwnership.ReadAsync(app, id))!;
        row.OwnerId.Should().BeNull("the owner is read from the PC");
        row.UpdatedBy.Should().Be(person.UserId);
        await TvSharedPc.ShouldBeListedAsync(app, pc.Slug, bearer, shared: true, inUse: true, tvId: id);
        (await OwnsAsync("")).Should().BeTrue();
        (await OwnsAsync(bearer)).Should().BeFalse();

        await using var db = app.Db();
        var member = await db.TvMembers.SingleAsync(m => m.TvId == id, Ct);
        (member.UserId, member.Source, member.GrantedBy).Should().Be((person.UserId, "connection", (Guid?)null));
        var trail = await db.CommandAudit.Where(a => a.TvId == id && a.UserId == person.UserId).Select(a => a.Command).ToListAsync(Ct);
        trail.Should().BeEquivalentTo([TvCommandNames.Add, TvCommandNames.MemberAdd, TvCommandNames.Pair]);

        async Task<bool> OwnsAsync(string token)
        {
            using var response = await app.GetAsync(TvRouteOwnership.TvsUrl, token);
            return (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()
                .Single(t => t.GetProperty("id").GetGuid() == id).GetProperty("isOwner").GetBoolean();
        }
    }

    [Fact]
    public async Task TwoMembersAtTheSameTime_EndWithOneTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (first, pc, agent) = await FreePcAsync(app, 32);
        await using var _ = agent;
        var second = await TvSharedPc.PersonAsync(app, "Primo", 33);
        await TvSharedPc.ShareAsync(app, pc, second.UserId);
        GuestSession[] people = [first, second];
        foreach (var person in people)
        {
            await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        }

        var answers = await Race.RunTogetherAsync(2, async i =>
        {
            using var response = await TvSharedPc.CreateAsync(app, pc.Slug, people[i].Login.AccessToken);
            return response.StatusCode;
        }, Ct);

        answers.Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.Conflict]);
        var tv = await TvSharedPc.TvOnAsync(app, pc.Slug);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().Equal(people[Array.IndexOf(answers, HttpStatusCode.OK)].UserId);
    }

    [Fact]
    public async Task TwoMembersChoosingAtTheSameTime_SendOneCommand()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (first, pc, agent) = await FreePcAsync(app, 34);
        await using var _ = agent;
        var second = await TvSharedPc.PersonAsync(app, "Primo", 35);
        await TvSharedPc.ShareAsync(app, pc, second.UserId);

        var race = Race.RunTogetherAsync(2, async i =>
        {
            using var response = await TvSharedPc.SelectAsync(app, pc.Slug, (i == 0 ? first : second).Login.AccessToken);
            return response.StatusCode;
        }, Ct);
        await TvSharedPc.AnswerAsync(agent, "tv.select.v1");

        (await race).Should().BeEquivalentTo([HttpStatusCode.OK, HttpStatusCode.Conflict]);
    }

    [Fact]
    public async Task TheMember_IsRefusedOnEveryOwnerRouteOfThatTv_AndCannotMoveItToAPcOfTheirOwn()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (person, pc, agent) = await FreePcAsync(app, 36);
        await using var _ = agent;
        var tv = await ConnectTvAsync(app, person, pc);
        var own = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC da Prima");

        await TvRouteOwnership.ShouldAnswerAsUnknownAsync(app, tv, person.Login.AccessToken);
        using var moved = await app.SendAsync(
            HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", new { agentSlug = own.Slug }, person.Login.AccessToken);

        moved.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await TvSharedPc.TvOnAsync(app, pc.Slug)).Should().Be(tv);
    }

    [Fact]
    public async Task TheEndOfTheShare_ClosesThePairing_AndTheTvStaysUntilTheOwnerRemovesThePerson()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (person, pc, agent) = await FreePcAsync(app, 37);
        await using var _ = agent;
        var tv = await ConnectTvAsync(app, person, pc);

        await TvSharedPc.EndShareAsync(app, pc, person.UserId);

        using (var pair = await app.PostAsync($"{TvSharedPc.PairUrl}?tvId={tv}", new { }, person.Login.AccessToken))
        {
            pair.StatusCode.Should().Be(HttpStatusCode.NotFound);
        }

        await TvSharedPc.ResumeShareAsync(app, pc, person.UserId);
        using (var state = await app.GetAsync($"/api/v1/tv/state?tvId={tv}", person.Login.AccessToken))
        {
            state.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);
        using var removed = await app.SendAsync(HttpMethod.Put, $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds = Array.Empty<Guid>() });
        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        using var gone = await app.PostAsync($"{TvSharedPc.PairUrl}?tvId={tv}", new { }, person.Login.AccessToken);
        gone.StatusCode.Should().Be(HttpStatusCode.NotFound, "the account no longer sees the TV");
    }

    [Fact]
    public async Task ATvMovedToAnotherSharedPc_IsNoLongerPairedByTheMember()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (person, pc, agent) = await FreePcAsync(app, 38);
        await using var _ = agent;
        var tv = await ConnectTvAsync(app, person, pc);
        var next = await app.PairAsync("PC do Quarto");
        await TvSharedPc.ShareAsync(app, next, person.UserId);
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);
        using var moved = await app.SendAsync(HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", new { agentSlug = next.Slug });
        moved.StatusCode.Should().Be(HttpStatusCode.OK);

        await TvSharedPc.ShouldBeInUseAsync(app.PostAsync($"{TvSharedPc.PairUrl}?tvId={tv}", new { }, person.Login.AccessToken));
    }

    [Fact]
    public async Task AfterTheTvIsDeleted_TheChoiceOfTheMemberIsOver()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var (person, pc, connected) = await FreePcAsync(app, 39);
        await using var agent = await TvSharedPc.PointAsync(app, pc, connected, person.Login.AccessToken);
        await ConnectTvAsync(app, person, pc);
        await app.ExecuteSqlAsync($"DELETE FROM tv.tvs WHERE agent_slug = '{pc.Slug}'");

        await TvSharedPc.ShouldBeInUseAsync(TvSharedPc.SelectAsync(app, pc.Slug, person.Login.AccessToken));
    }
}
