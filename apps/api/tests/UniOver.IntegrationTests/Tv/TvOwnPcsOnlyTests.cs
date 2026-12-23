using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// The administrator follows the same rule as everyone (ADR 0043, step a): only the PCs the account paired are listed,
/// searched, chosen and bound, and a TV only moves between PCs of the same account. A TV shared with the administrator lends
/// nothing of its PC, and every refusal is the answer of a PC that does not exist.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOwnPcsOnlyTests(PostgresFixture postgres)
{
    private const string ConfigUrl = "/api/v1/tv/config";
    private const string BindUrl = "/api/v1/tv/config/agent";
    private const string NearbyUrl = "/api/v1/tv/tvs/nearby";
    private const string SelectUrl = "/api/v1/tv/tvs/nearby/select";
    private const string TvsUrl = "/api/v1/tv/tvs";
    private const string UnknownPc = "pc-que-nao-existe";
    private const string OpaqueTvId = "a1b2c3d4e5f60718";

    private static readonly string[] TvOnly = ["module:tv", "tv:control"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(TimeSpan.FromSeconds(20), Ct);

    /// <summary>A PC and its TV of another person of the home, shared with the administrator.</summary>
    private sealed record Shared(Guid PersonId, PairedAgent Pc, Guid Tv);

    private static async Task<Guid> AdministratorIdAsync(TvApp app)
    {
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        return await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    private static async Task HandOverAsync(TvApp app, string slug, Guid personId)
    {
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await devices.Agents.Where(a => a.Slug == slug).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, personId), Ct);
    }

    private static async Task<Shared> ShareWithTheAdministratorAsync(TvApp app, int ipSuffix, bool isDefault = false)
    {
        var person = await app.NewGuestAsync("Sogro", TvOnly, ipSuffix);
        var pc = await app.PairAsync("PC do Sogro");
        await HandOverAsync(app, pc.Slug, person.UserId);

        var administrator = await AdministratorIdAsync(app);
        var now = DateTimeOffset.UtcNow;
        await using var db = app.Db();
        var tv = ConfiguredTv.Create("TV do Sogro", pc.Slug, isDefault, person.UserId, now);
        db.Tvs.Add(tv);
        db.TvMembers.Add(TvMember.Create(tv.Id, person.UserId, now));
        db.TvMembers.Add(TvMember.Create(tv.Id, administrator, now));
        await db.SaveChangesAsync(Ct);
        app.Services.GetRequiredService<ITvAgentResolver>().Invalidate();
        return new Shared(person.UserId, pc, tv.Id);
    }

    private static async Task<FakeAgent> ConnectAsync(TvApp app, PairedAgent pc)
    {
        var agent = await app.ConnectAsync(pc);
        await agent.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.android", "tv.discovery.v1", "tv.select.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(pc.Slug)?.Capabilities.Contains("tv.select.v1", StringComparer.Ordinal) == true, "hello");
        return agent;
    }

    private static async Task<VirtualAuthenticator> ConfirmedAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, "tv.bind-agent");
        return authenticator;
    }

    /// <summary>Status and body without the trace id: two refusals are the same when these are equal.</summary>
    private static async Task<string> AnswerAsync(Task<HttpResponseMessage> request)
    {
        using var response = await Within(request);
        var text = await response.Content.ReadAsStringAsync(Ct);
        if (text.Length > 0 && JsonNode.Parse(text) is JsonObject json)
        {
            json.Remove("traceId");
            text = json.ToJsonString();
        }

        return $"{(int)response.StatusCode} {text}";
    }

    private static async Task<List<string?>> SlugsAsync(TvApp app, string url)
    {
        using var response = await app.GetAsync(url);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        return [.. body.GetProperty("agents").EnumerateArray().Select(a => a.GetProperty("slug").GetString())];
    }

    private static async Task<string> PcOfAsync(TvApp app, Guid tvId)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.Id == tvId).Select(t => t.AgentSlug).SingleAsync(Ct);
    }

    private static Task<HttpResponseMessage> MoveAsync(TvApp app, bool byConfig, Guid tvId, string slug) => byConfig
        ? app.SendAsync(HttpMethod.Put, BindUrl, new { agentSlug = slug })
        : app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{tvId}", new { agentSlug = slug });

    /// <summary>A key on the TV is the first command its PC sees, so nothing refused earlier was sent to it.</summary>
    private static async Task NothingReachedAsync(TvApp app, FakeAgent agent, Guid tvId)
    {
        var probe = app.PostAsync($"/api/v1/tv/keys?tvId={tvId}", new { key = "MUTE" });
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("body").GetProperty("key").GetString().Should().Be("MUTE");
        await TvApp.ReplyAsync(agent, command);
        (await Within(probe)).Dispose();
    }

    /// <summary>Same proof for a PC with no TV: the search it is asked for now is the first command it sees.</summary>
    private static async Task NothingReachedAPcWithoutTvAsync(TvApp app, FakeAgent agent, string slug)
    {
        var probe = app.GetAsync($"{NearbyUrl}?agent={slug}");
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.discover.v1");
        await TvApp.ReplyAsync(agent, command, TvApp.Failed("probe"));
        (await Within(probe)).Dispose();
    }

    private static async Task RevokeAsync(TvApp app, PairedAgent pc)
    {
        using var revoke = await app.PostAsync($"/api/v1/devices/agents/{pc.Id}/revoke");
        revoke.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task ATvSharedWithTheAdministrator_DoesNotPutItsPcOnTheListsOfChoices()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await ShareWithTheAdministratorAsync(app, 111);

        (await SlugsAsync(app, ConfigUrl)).Should().Equal(TvApp.AgentSlug);
        (await SlugsAsync(app, BindUrl)).Should().Equal(TvApp.AgentSlug);
    }

    [Fact]
    public async Task ATvSharedWithTheAdministrator_DoesNotLetItsPcBeSearchedOrSwitched()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var shared = await ShareWithTheAdministratorAsync(app, 112);
        await using var agent = await ConnectAsync(app, shared.Pc);

        (await AnswerAsync(app.PostAsync(SelectUrl, new { agentSlug = shared.Pc.Slug, tvId = OpaqueTvId })))
            .Should().Be(await AnswerAsync(app.PostAsync(SelectUrl, new { agentSlug = UnknownPc, tvId = OpaqueTvId })))
            .And.StartWith("404 ");
        (await AnswerAsync(app.GetAsync($"{NearbyUrl}?agent={shared.Pc.Slug}")))
            .Should().Be(await AnswerAsync(app.GetAsync($"{NearbyUrl}?agent={UnknownPc}")))
            .And.StartWith("404 ");

        // With no PC named, the only one connected belongs to someone else and is not picked.
        (await AnswerAsync(app.GetAsync(NearbyUrl))).Should().Contain("\"offline\"");

        await NothingReachedAsync(app, agent, shared.Tv);
    }

    [Fact]
    public async Task ATvSharedWithTheAdministrator_DoesNotLetItsPcTakeAnotherTv()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var shared = await ShareWithTheAdministratorAsync(app, 113);
        using var authenticator = await ConfirmedAsync(app);
        await using var agent = await ConnectAsync(app, shared.Pc);
        Guid ownTv;
        await using (var db = app.Db())
        {
            ownTv = await db.Tvs.Where(t => t.AgentSlug == TvApp.AgentSlug).Select(t => t.Id).SingleAsync(Ct);
        }

        var before = await app.TvFingerprintAsync();

        (await AnswerAsync(app.PostAsync(TvsUrl, new { agentSlug = shared.Pc.Slug, name = "TV nova" })))
            .Should().Be(await AnswerAsync(app.PostAsync(TvsUrl, new { agentSlug = UnknownPc, name = "TV nova" })))
            .And.StartWith("400 ");
        foreach (var byConfig in new[] { true, false })
        {
            (await AnswerAsync(MoveAsync(app, byConfig, ownTv, shared.Pc.Slug)))
                .Should().Be(await AnswerAsync(MoveAsync(app, byConfig, ownTv, UnknownPc)))
                .And.StartWith("400 ");
        }

        (await app.TvFingerprintAsync()).Should().Be(before);
        await NothingReachedAsync(app, agent, shared.Tv);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheAdministrator_DoesNotMoveTheTvOfAnotherAccount_ToAPcOfTheirs(bool byConfig)
    {
        // The TV of the other account is the default one: the only one PUT /config/agent reaches.
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });
        var shared = await ShareWithTheAdministratorAsync(app, byConfig ? 114 : 115, isDefault: true);
        using var authenticator = await ConfirmedAsync(app);
        await using var theirs = await ConnectAsync(app, shared.Pc);
        await using var mine = await ConnectAsync(app, app.Agent);
        var before = await app.TvFingerprintAsync();
        // By id the TV of somebody else does not exist; the old route has no 404 and refuses the PC.
        var refusal = byConfig ? "400 " : "404 ";

        (await AnswerAsync(MoveAsync(app, byConfig, shared.Tv, TvApp.AgentSlug)))
            .Should().Be(await AnswerAsync(MoveAsync(app, byConfig, shared.Tv, UnknownPc)))
            .And.StartWith(refusal);

        (await PcOfAsync(app, shared.Tv)).Should().Be(shared.Pc.Slug);
        (await app.TvFingerprintAsync()).Should().Be(before);
        await NothingReachedAsync(app, theirs, shared.Tv);
        await NothingReachedAPcWithoutTvAsync(app, mine, TvApp.AgentSlug);

        // Removing the PC does not hand its TV over: it is still the TV of the account that paired it.
        await RevokeAsync(app, shared.Pc);
        (await AnswerAsync(MoveAsync(app, byConfig, shared.Tv, TvApp.AgentSlug))).Should().StartWith(refusal);
        (await PcOfAsync(app, shared.Tv)).Should().Be(shared.Pc.Slug);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task AnAccount_MovesItsTv_FromARemovedPc_ToItsNewPc(bool byConfig)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedAsync(app);
        Guid tvId;
        await using (var db = app.Db())
        {
            tvId = await db.Tvs.Where(t => t.AgentSlug == TvApp.AgentSlug).Select(t => t.Id).SingleAsync(Ct);
        }

        await RevokeAsync(app, app.Agent);
        var next = await app.PairAsync("PC Novo");

        using var moved = await MoveAsync(app, byConfig, tvId, next.Slug);

        moved.StatusCode.Should().Be(HttpStatusCode.OK);
        (await PcOfAsync(app, tvId)).Should().Be(next.Slug);
    }

    [Fact]
    public async Task TheTvOfAnotherAccount_IsNotRenamedNorAdjusted_EvenKeepingItsPc()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });
        var shared = await ShareWithTheAdministratorAsync(app, 116, isDefault: true);
        using var authenticator = await ConfirmedAsync(app);
        var tvUrl = $"{TvsUrl}/{shared.Tv}";

        using var renamed = await app.SendAsync(HttpMethod.Patch, tvUrl, new { name = "Sala" });
        using var adjusted = await app.SendAsync(HttpMethod.Patch, tvUrl, new { allowBackgroundAppClosing = true });
        using var samePc = await app.SendAsync(HttpMethod.Patch, tvUrl, new { agentSlug = shared.Pc.Slug, name = "Quarto" });
        using var byConfig = await app.SendAsync(HttpMethod.Put, BindUrl, new { agentSlug = shared.Pc.Slug, name = "Cozinha" });

        new[] { renamed, adjusted, samePc }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.NotFound);
        byConfig.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using var db = app.Db();
        var tv = await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == shared.Tv, Ct);
        tv.Name.Should().Be("TV do Sogro");
        tv.AllowBackgroundAppClosing.Should().BeFalse();
        tv.AgentSlug.Should().Be(shared.Pc.Slug);
    }

    [Fact]
    public async Task WhoSeesWhichTv_IsTheSame_BeforeAndAfterTheRefusalsAndTheMoves()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var administrator = await AdministratorIdAsync(app);
        var shared = await ShareWithTheAdministratorAsync(app, 117);
        var sharedWith = await app.NewHouseGuestAsync("Usa a padrão", TvOnly, 118);
        var removed = await app.NewGuestAsync("Retirada", TvOnly, 119);
        await app.ExecuteSqlAsync($"INSERT INTO tv.tv_member_optouts (user_id, created_at) VALUES ('{removed.UserId}', now())");
        using var authenticator = await ConfirmedAsync(app);
        Guid ownTv;
        await using (var db = app.Db())
        {
            ownTv = await db.Tvs.Where(t => t.IsDefault).Select(t => t.Id).SingleAsync(Ct);
        }

        var expected = new Dictionary<Guid, Guid[]>
        {
            [administrator] = [ownTv, shared.Tv],
            [shared.PersonId] = [shared.Tv],
            [sharedWith.UserId] = [ownTv],
            [removed.UserId] = [],
        };
        await AccessIsAsync(app, expected);

        // A refused move of the shared TV, a refused rename of it and a real move of the administrator's own TV.
        (await AnswerAsync(MoveAsync(app, byConfig: false, shared.Tv, TvApp.AgentSlug))).Should().StartWith("404 ");
        using var renamed = await app.SendAsync(HttpMethod.Patch, $"{TvsUrl}/{shared.Tv}", new { name = "Sala" });
        renamed.StatusCode.Should().Be(HttpStatusCode.NotFound);
        var next = await app.PairAsync("PC Novo");
        using var moved = await MoveAsync(app, byConfig: true, ownTv, next.Slug);
        moved.StatusCode.Should().Be(HttpStatusCode.OK);

        await AccessIsAsync(app, expected);
    }

    [Fact]
    public async Task WhetherAnAccountPairedAPc_IsAnsweredByItsRow_RemovedOrPairedAgainIncluded()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var administrator = await AdministratorIdAsync(app);
        var person = await app.NewGuestAsync("Sogro", TvOnly, 120);
        var removed = await app.PairAsync("PC Sala");
        (await PairedAsync(app, administrator, removed.Slug)).Should().BeTrue();

        await RevokeAsync(app, removed);

        (await PairedAsync(app, administrator, removed.Slug)).Should().BeTrue("the removed PC keeps its row");
        (await PairedAsync(app, person.UserId, removed.Slug)).Should().BeFalse();
        (await PairedAsync(app, administrator, UnknownPc)).Should().BeFalse();

        // Another account pairs a PC with the same name: the removed row keeps its slug, so each row answers for its account.
        var again = await PairOwnAsync(app, person.Login.AccessToken, "PC Sala");
        again.Should().NotBe(removed.Slug);
        (await PairedAsync(app, person.UserId, again)).Should().BeTrue();
        (await PairedAsync(app, administrator, again)).Should().BeFalse();
        (await PairedAsync(app, administrator, removed.Slug)).Should().BeTrue();

        // Were the very same slug to pass to another account, the row there is now is the one that answers.
        await HandOverAsync(app, removed.Slug, person.UserId);
        (await PairedAsync(app, person.UserId, removed.Slug)).Should().BeTrue();
        (await PairedAsync(app, administrator, removed.Slug)).Should().BeFalse();
    }

    private static async Task<bool> PairedAsync(TvApp app, Guid userId, string slug)
    {
        await using var scope = app.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<IAgentDirectory>().WasPairedByAsync(userId, slug, Ct);
    }

    /// <summary>An ordinary account pairs a PC through the self-service route; returns its slug.</summary>
    private static async Task<string> PairOwnAsync(TvApp app, string token, string name)
    {
        using var start = await app.PostAsync(
            "/api/v1/devices/pairing/start", new { agentName = name, platform = "windows", agentVersion = "2.0.0" }, bearer: null);
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        var userCode = (await TvApp.JsonAsync(start)).GetProperty("userCode").GetString();
        using var approve = await app.PostAsync("/api/v1/devices/pairing/approve-own", new { userCode }, token);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(approve)).GetProperty("slug").GetString()!;
    }

    private static async Task AccessIsAsync(TvApp app, Dictionary<Guid, Guid[]> expected)
    {
        using var response = await app.GetAsync($"{TvsUrl}/access?" + string.Join('&', expected.Keys.Select(id => $"userId={id}")));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var people = (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray()
            .ToDictionary(
                p => p.GetProperty("userId").GetGuid(),
                p => p.GetProperty("tvIds").EnumerateArray().Select(id => id.GetGuid()).ToList());
        people.Keys.Should().BeEquivalentTo(expected.Keys);
        foreach (var (person, tvs) in expected)
        {
            people[person].Should().BeEquivalentTo(tvs);
        }
    }
}
