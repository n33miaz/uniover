using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// An account that is not the administrator finds, chooses and pairs a TV on the network of a PC it paired itself. The
/// administrator's PC, the PC of a TV shared with the account and a removed PC all answer like a PC that does not exist,
/// and nothing reaches their agents.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOwnPcDiscoveryTests(PostgresFixture postgres)
{
    private const string OwnPcsUrl = "/api/v1/tv/config/agent";
    private const string NearbyUrl = "/api/v1/tv/tvs/nearby";
    private const string SelectUrl = "/api/v1/tv/tvs/nearby/select";
    private const string PairUrl = "/api/v1/tv/pair";
    private const string TvId = "a1b2c3d4e5f60718";
    private const string Code = "A1B2C3";

    private static readonly string[] TvOnly = ["module:tv", "tv:control"];

    private static readonly string[] OwnPcFields =
        ["slug", "name", "platform", "online", "tvId", "shared", "inUse", "takesPermission"];

    private static readonly object[] PairBodies = [new { }, new { code = Code }, new { cancel = true }];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<T> Within<T>(Task<T> task) => await task.WaitAsync(TimeSpan.FromSeconds(20), Ct);

    /// <summary>The account pairs its own PC through the self-service route, which also creates its TV.</summary>
    private static async Task<(PairedAgent Pc, Guid Tv)> PairOwnAsync(TvApp app, GuestSession guest, string name)
    {
        using var start = await app.PostAsync(
            "/api/v1/devices/pairing/start", new { agentName = name, platform = "windows", agentVersion = "2.0.0" }, bearer: null);
        start.EnsureSuccessStatusCode();
        var started = await TvApp.JsonAsync(start);
        using var approve = await app.PostAsync(
            "/api/v1/devices/pairing/approve-own",
            new { userCode = started.GetProperty("userCode").GetString(), tvName = "TV de " + name },
            guest.Login.AccessToken);
        approve.StatusCode.Should().Be(HttpStatusCode.OK);
        var id = (await TvApp.JsonAsync(approve)).GetProperty("id").GetGuid();
        using var poll = await app.PostAsync(
            "/api/v1/devices/pairing/poll",
            new { pairingId = started.GetProperty("pairingId").GetGuid(), deviceCode = started.GetProperty("deviceCode").GetString() },
            bearer: null);
        poll.EnsureSuccessStatusCode();
        var polled = await TvApp.JsonAsync(poll);
        var pc = new PairedAgent(id, polled.GetProperty("agentId").GetString()!, polled.GetProperty("deviceToken").GetString()!);
        await using var db = app.Db();
        return (pc, await db.Tvs.Where(t => t.AgentSlug == pc.Slug).Select(t => t.Id).SingleAsync(Ct));
    }

    /// <summary>A PC of the administrator whose TV is shared with <paramref name="guest"/>.</summary>
    private static async Task<(PairedAgent Pc, Guid Tv)> ShareTvAsync(TvApp app, GuestSession guest)
    {
        var pc = await app.PairAsync("PC Compartilhado");
        await using var db = app.Db();
        var now = DateTimeOffset.UtcNow;
        var tv = ConfiguredTv.Create("TV Compartilhada", pc.Slug, isDefault: false, guest.UserId, now);
        db.Tvs.Add(tv);
        db.TvMembers.Add(TvMember.Create(tv.Id, guest.UserId, now));
        await db.SaveChangesAsync(Ct);
        return (pc, tv.Id);
    }

    /// <summary>
    /// The trail without the membership entries: pairing a PC writes one for the new TV before any command is sent.
    /// </summary>
    private static IQueryable<CommandAuditEntry> SentCommands(TvDbContext db) =>
        db.CommandAudit.AsNoTracking().Where(a => a.Command != TvCommandNames.MemberAdd && a.Command != TvCommandNames.MemberRemove);

    private static async Task<Guid> TvOfAsync(TvApp app, string slug)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.AgentSlug == slug).Select(t => t.Id).SingleAsync(Ct);
    }

    private static async Task<FakeAgent> ConnectAsync(TvApp app, PairedAgent pc)
    {
        var agent = await app.ConnectAsync(pc);
        await agent.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.android", "tv.discovery.v1", "tv.select.v1", "tv.pair.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(pc.Slug)?.Capabilities.Contains("tv.pair.v1", StringComparer.Ordinal) == true, "hello");
        return agent;
    }

    private static async Task AnswerSearchAsync(TvApp app, FakeAgent agent, string url, string token)
    {
        var request = app.GetAsync(url, token);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("type").GetString().Should().Be("tv.discover.v1");
        await agent.SendTextAsync(agent.Envelope(
            "tv.discovery.v1",
            new JsonObject
            {
                ["requestId"] = command.GetProperty("body").GetProperty("requestId").GetGuid(),
                ["tvs"] = new JsonArray(new JsonObject { ["id"] = TvId, ["kind"] = "android", ["name"] = "Sala", ["controlled"] = false }),
                ["at"] = "2026-10-31T12:00:00Z",
            },
            command.GetProperty("id").GetGuid()));
        await TvApp.ReplyAsync(agent, command);
        using var response = await Within(request);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.GetProperty("status").GetString().Should().Be("ok");
        body.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetString()).Should().Equal(TvId);
    }

    private static async Task<List<string?>> OwnSlugsAsync(TvApp app, string? bearer = "") =>
        [.. (await OwnPcsAsync(app, bearer)).Select(pc => pc.Slug)];

    /// <summary>Each own PC with the TV it drives.</summary>
    private static async Task<List<(string? Slug, Guid? Tv)>> OwnPcsAsync(TvApp app, string? bearer = "")
    {
        using var response = await app.GetAsync(OwnPcsUrl, bearer);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await TvApp.JsonAsync(response);
        body.EnumerateObject().Select(p => p.Name).Should().Equal(["agents"], "nothing about the default TV comes along");
        var agents = body.GetProperty("agents").EnumerateArray().ToList();
        agents.Should().OnlyContain(a => a.EnumerateObject().Select(p => p.Name)
            .SequenceEqual(OwnPcFields));
        return [.. agents.Select(a => (a.GetProperty("slug").GetString(),
            a.GetProperty("tvId").ValueKind == JsonValueKind.Null ? (Guid?)null : a.GetProperty("tvId").GetGuid()))];
    }

    private static async Task RefusedLikeAnUnknownPcAsync(TvApp app, string slug, string token)
    {
        using var unknown = await app.GetAsync($"{NearbyUrl}?agent=pc-que-nao-existe", token);
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        var expected = (await TvApp.JsonAsync(unknown)).GetProperty("title").GetString();

        using var search = await Within(app.GetAsync($"{NearbyUrl}?agent={slug}", token));
        using var select = await Within(app.PostAsync(SelectUrl, new { agentSlug = slug, tvId = TvId }, token));

        foreach (var response in new[] { search, select })
        {
            response.StatusCode.Should().Be(HttpStatusCode.NotFound);
            (await TvApp.JsonAsync(response)).GetProperty("title").GetString().Should().Be(expected);
        }
    }

    private static async Task PairRefusedAsync(TvApp app, string url, string token)
    {
        foreach (var body in PairBodies)
        {
            using var response = await Within(app.PostAsync(url, body, token));
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, JsonSerializer.Serialize(body));
        }
    }

    /// <summary>
    /// The key of <paramref name="token"/> (the administrator by default) is the first command the agent sees, so nothing
    /// refused before it was sent.
    /// </summary>
    private static async Task NothingReachedAsync(TvApp app, FakeAgent agent, Guid tvId, string? token = "")
    {
        var probe = app.PostAsync($"/api/v1/tv/keys?tvId={tvId}", new { key = "MUTE" }, token);
        var command = await TvApp.NextCommandAsync(agent);
        command.GetProperty("body").GetProperty("key").GetString().Should().Be("MUTE");
        await TvApp.ReplyAsync(agent, command);
        (await Within(probe)).Dispose();
    }

    [Fact]
    public async Task AGuest_ListsSearchesChoosesAndPairs_OnItsOwnPc_AndTheHistoryRecordsIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Raphael", TvOnly, 101);
        var token = guest.Login.AccessToken;
        var (pc, tv) = await PairOwnAsync(app, guest, "PC Raphael");
        await using var others = await ConnectAsync(app, app.Agent);
        await using var agent = await ConnectAsync(app, pc);

        (await OwnSlugsAsync(app, token)).Should().Equal(pc.Slug);
        await AnswerSearchAsync(app, agent, $"{NearbyUrl}?agent={pc.Slug}", token);
        await AnswerSearchAsync(app, agent, NearbyUrl, token);

        var select = app.PostAsync(SelectUrl, new { agentSlug = pc.Slug, tvId = TvId }, token);
        var selected = await TvApp.NextCommandAsync(agent);
        selected.GetProperty("type").GetString().Should().Be("tv.select.v1");
        await TvApp.ReplyAsync(agent, selected);
        using (var response = await Within(select))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await TvApp.JsonAsync(response)).GetProperty("status").GetString().Should().Be("ok");
        }

        foreach (var body in PairBodies)
        {
            var pair = app.PostAsync($"{PairUrl}?tvId={tv}", body, token);
            var command = await TvApp.NextCommandAsync(agent);
            command.GetProperty("type").GetString().Should().Be("tv.pair.v1");
            await TvApp.ReplyAsync(agent, command);
            using var response = await Within(pair);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await TvApp.WaitUntilAsync(async () =>
        {
            await using var db = app.Db();
            return await SentCommands(db).CountAsync(Ct) == 7;
        }, "audit rows");
        await using var audit = app.Db();
        var rows = await SentCommands(audit).ToListAsync(Ct);
        rows.Select(r => r.Command).Order(StringComparer.Ordinal).Should().Equal(
            new[] { TvCommandNames.ConfigBind, TvCommandNames.Discover, TvCommandNames.Discover, TvCommandNames.Pair, TvCommandNames.Pair, TvCommandNames.Pair, TvCommandNames.Select }
                .Order(StringComparer.Ordinal));
        rows.Should().OnlyContain(r => r.UserId == guest.UserId && r.AgentId == pc.Slug);
        await NothingReachedAsync(app, others, await TvOfAsync(app, app.Agent.Slug));
    }

    [Fact]
    public async Task AGuest_OnTheAdministratorsPc_AndOnThePcOfASharedTv_GetsNotFound_AndNothingReachesTheAgents()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Raphael", TvOnly, 102);
        var token = guest.Login.AccessToken;
        var (own, _) = await PairOwnAsync(app, guest, "PC Raphael");
        var (shared, sharedTv) = await ShareTvAsync(app, guest);
        var adminTv = await TvOfAsync(app, app.Agent.Slug);
        await using var adminAgent = await ConnectAsync(app, app.Agent);
        await using var sharedAgent = await ConnectAsync(app, shared);

        await RefusedLikeAnUnknownPcAsync(app, app.Agent.Slug, token);
        await RefusedLikeAnUnknownPcAsync(app, shared.Slug, token);
        await PairRefusedAsync(app, $"{PairUrl}?tvId={adminTv}", token);
        await PairRefusedAsync(app, $"{PairUrl}?tvId={sharedTv}", token);
        (await OwnSlugsAsync(app, token)).Should().Equal(own.Slug);

        // With no PC named, the connected PCs of other people are never picked, even with the own one off.
        using (var search = await Within(app.GetAsync(NearbyUrl, token)))
        {
            (await TvApp.JsonAsync(search)).GetProperty("status").GetString().Should().Be("offline");
        }

        await NothingReachedAsync(app, adminAgent, adminTv);
        await NothingReachedAsync(app, sharedAgent, sharedTv);
        await using var db = app.Db();
        (await SentCommands(db).AnyAsync(a => a.UserId == guest.UserId, Ct)).Should().BeFalse();
    }

    [Fact]
    public async Task AGuestThatOnlySharesTheDefaultTv_CannotPairIt_AndHasNoPcToSearchWith()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewHouseGuestAsync("Visita", TvOnly, 103);
        await using var agent = await ConnectAsync(app, app.Agent);

        await PairRefusedAsync(app, PairUrl, guest.Login.AccessToken);
        (await OwnSlugsAsync(app, guest.Login.AccessToken)).Should().BeEmpty();
        using var search = await Within(app.GetAsync(NearbyUrl, guest.Login.AccessToken));
        (await TvApp.JsonAsync(search)).GetProperty("status").GetString().Should().Be("offline");

        await NothingReachedAsync(app, agent, await TvOfAsync(app, app.Agent.Slug));
    }

    [Fact]
    public async Task EachOwnPc_SaysTheTvItDrives_OrNone_AndNeverATvOfAnotherAccount()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Raphael", TvOnly, 107);
        var other = await app.NewGuestAsync("Vizinha", TvOnly, 108);
        var token = guest.Login.AccessToken;
        var (with, tv) = await PairOwnAsync(app, guest, "PC Sala");
        var (without, removed) = await PairOwnAsync(app, guest, "PC Quarto");
        var (foreign, foreignTv) = await PairOwnAsync(app, other, "PC Vizinha");
        var (_, sharedTv) = await ShareTvAsync(app, guest);
        await using (var db = app.Db())
        {
            await db.TvMembers.Where(m => m.TvId == removed).ExecuteDeleteAsync(Ct);
            await db.Tvs.Where(t => t.Id == removed).ExecuteDeleteAsync(Ct);
        }

        var own = await OwnPcsAsync(app, token);

        own.Should().BeEquivalentTo(new (string?, Guid?)[] { (with.Slug, tv), (without.Slug, null) });
        own.Select(pc => pc.Tv).Should().NotContain([sharedTv, foreignTv, await TvOfAsync(app, app.Agent.Slug)]);
        (await OwnPcsAsync(app, other.Login.AccessToken)).Should().Equal((foreign.Slug, foreignTv));
        (await OwnPcsAsync(app)).Select(pc => pc.Tv).Should().NotContain([tv, foreignTv]);
    }

    [Fact]
    public async Task AnOwnPc_SaysItsTv_EvenWithoutAMembership()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Raphael", TvOnly, 109);
        var (pc, tv) = await PairOwnAsync(app, guest, "PC Raphael");
        await using (var db = app.Db())
        {
            await db.TvMembers.Where(m => m.TvId == tv && m.UserId == guest.UserId).ExecuteDeleteAsync(Ct);
        }

        (await OwnPcsAsync(app, guest.Login.AccessToken)).Should().Equal((pc.Slug, tv));
    }

    [Fact]
    public async Task TheAdministrator_IsRefusedOnAGuestsPc_AndDoesNotSeeItAmongItsOwn()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Raphael", TvOnly, 104);
        var (pc, tv) = await PairOwnAsync(app, guest, "PC Raphael");
        await using var agent = await ConnectAsync(app, pc);

        await RefusedLikeAnUnknownPcAsync(app, pc.Slug, app.Login.AccessToken);
        (await OwnSlugsAsync(app)).Should().Equal(app.Agent.Slug);

        await NothingReachedAsync(app, agent, tv, guest.Login.AccessToken);
    }

    [Fact]
    public async Task WithoutTheTvModule_EveryRouteIsForbidden_EvenOnAnOwnPc()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Sem TV", ["module:training"], 105);
        var token = guest.Login.AccessToken;
        var (pc, tv) = await PairOwnAsync(app, guest, "PC Sem TV");

        using var list = await app.GetAsync(OwnPcsUrl, token);
        using var search = await app.GetAsync($"{NearbyUrl}?agent={pc.Slug}", token);
        using var select = await app.PostAsync(SelectUrl, new { agentSlug = pc.Slug, tvId = TvId }, token);
        using var pair = await app.PostAsync($"{PairUrl}?tvId={tv}", new { }, token);

        new[] { list, search, select, pair }.Should().OnlyContain(r => r.StatusCode == HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task ARemovedPc_IsNotFound_AndLeavesTheList()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var guest = await app.NewGuestAsync("Raphael", TvOnly, 106);
        var token = guest.Login.AccessToken;
        var (pc, tv) = await PairOwnAsync(app, guest, "PC Raphael");
        using (var revoke = await app.PostAsync($"/api/v1/devices/agents/{pc.Id}/revoke"))
        {
            revoke.EnsureSuccessStatusCode();
        }

        await RefusedLikeAnUnknownPcAsync(app, pc.Slug, token);
        await PairRefusedAsync(app, $"{PairUrl}?tvId={tv}", token);
        (await OwnSlugsAsync(app, token)).Should().BeEmpty();
    }
}
