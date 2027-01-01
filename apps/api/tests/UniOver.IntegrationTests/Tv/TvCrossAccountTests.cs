using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>
/// Two ordinary accounts, each with every permission of the TV module and its own PC and TV. One of them calls every route
/// of <see cref="TvPermissionMap.Routes"/> naming the TV, the shortcut, the schedule or the PC of the other, and gets the
/// same answer as for an item that does not exist: nothing reaches either PC and nothing is written, history included.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class TvCrossAccountTests(PostgresFixture postgres)
{
    private const string UnknownPc = "pc-that-does-not-exist";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>What a request names: a TV, shortcuts, a schedule version and a PC.</summary>
    private sealed record Target(Guid Tv, Guid[] Shortcuts, long Version, string Pc, DateTimeOffset Now);

    private sealed record Call(string Url, object? Body = null);

    /// <summary>
    /// One route: how to call it, the status of an item that does not exist and, when the route takes the id of something
    /// that belongs to a TV, that the call is repeated on the caller's own TV with the other account's item.
    /// </summary>
    private sealed record Case(string Route, HttpStatusCode Expected, Func<Target, Call> Build, HttpStatusCode? OnOwnTv = null);

    private sealed record Account(GuestSession Session, PairedAgent Pc, string Name, Guid Tv, Guid[] Shortcuts);

    private static readonly Case[] Cases =
    [
        OnTv("GET", "state"),
        OnTv("GET", "shortcuts"),
        OnTv("GET", "layout"),
        OnTv("GET", "events"),
        // The lists of the account take no TV: naming the other one changes nothing in the answer.
        new("GET /api/v1/tv/tvs", HttpStatusCode.OK, t => new($"/api/v1/tv/tvs?tvId={t.Tv}")),
        new("GET /api/v1/tv/permission", HttpStatusCode.OK, t => new($"/api/v1/tv/permission?tvId={t.Tv}")),
        new("GET /api/v1/tv/config/agent", HttpStatusCode.BadRequest, t => new($"/api/v1/tv/config/agent?tvId={t.Tv}")),
        new("GET /api/v1/tv/tvs/nearby", HttpStatusCode.NotFound, t => new($"/api/v1/tv/tvs/nearby?agent={t.Pc}")),
        new("POST /api/v1/tv/tvs/nearby/select", HttpStatusCode.NotFound,
            t => new("/api/v1/tv/tvs/nearby/select", new { agentSlug = t.Pc, tvId = "0123456789abcdef" })),
        OnTv("POST", "pair", new { }),
        OnTv("POST", "keys", new { key = "HOME" }),
        OnTv("POST", "text", new { text = "filme" }),
        OnTv("POST", "wake"),
        OnTv("POST", "presence"),
        OnTv("POST", "settings/open", new { screen = "WIFI" }),
        OnTv("POST", "inputs/refresh"),
        OnTv("POST", "inputs/select", new { inputId = "tvinput.hdmi1" }),
        OnTv("POST", "permission/request"),
        OnTv("POST", "permission/lease", new { leaseId = Guid.NewGuid(), active = true }),
        OnTv("POST", "cleanup"),
        OnTv("GET", "cleanup/latest"),
        OnTv("POST", "power/off"),
        OnTv("POST", "power/on"),
        OnTv("GET", "power/schedule"),
        new("PUT /api/v1/tv/power/schedule", HttpStatusCode.NotFound,
            t => new(
                $"/api/v1/tv/power/schedule?tvId={t.Tv}",
                new { dueAtUtc = t.Now.AddHours(2), timeZone = "America/Sao_Paulo", version = t.Version }),
            OnOwnTv: HttpStatusCode.Conflict),
        new("DELETE /api/v1/tv/power/schedule", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/power/schedule?tvId={t.Tv}&version={t.Version}"),
            OnOwnTv: HttpStatusCode.Conflict),
        new("POST /api/v1/tv/shortcuts/{id:guid}/launch", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/shortcuts/{t.Shortcuts[0]}/launch?tvId={t.Tv}"),
            OnOwnTv: HttpStatusCode.NotFound),
        OnTv("POST", "shortcuts/refresh"),
        new("PATCH /api/v1/tv/shortcuts/{id:guid}", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/shortcuts/{t.Shortcuts[0]}?tvId={t.Tv}", new { customLabel = "Meu app", enabled = false }),
            OnOwnTv: HttpStatusCode.NotFound),
        new("PUT /api/v1/tv/shortcuts/order", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/shortcuts/order?tvId={t.Tv}", new { ids = t.Shortcuts.Reverse().ToArray() }),
            OnOwnTv: HttpStatusCode.BadRequest),
        OnTv("GET", "livre/sleep"),
        OnTv("POST", "livre/sleep", new { minutes = 0 }),
        // Managing a TV: the caller has the confirmation, so only the ownership refuses.
        new("POST /api/v1/tv/tvs", HttpStatusCode.BadRequest, t => new("/api/v1/tv/tvs", new { agentSlug = t.Pc, name = "TV adicional" })),
        new("PATCH /api/v1/tv/tvs/{id:guid}", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/tvs/{t.Tv}", new { agentSlug = t.Pc, name = "TV adicional" }),
            OnOwnTv: HttpStatusCode.BadRequest),
        OnTvId("DELETE", ""),
        OnTvId("PUT", "/default"),
        OnTvId("POST", "/open"),
        new("POST /api/v1/tv/tvs/{id:guid}/phone-access", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/tvs/{t.Tv}/phone-access", new { agentSlug = t.Pc }), OnOwnTv: HttpStatusCode.NotFound),
        OnTvId("POST", "/phone-access/put", new { transferId = Guid.NewGuid(), @sealed = new string('A', 128) }),
        new("DELETE /api/v1/tv/tvs/{id:guid}/phone-access/{agentSlug}", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/tvs/{t.Tv}/phone-access/{t.Pc}"), OnOwnTv: HttpStatusCode.NotFound),
        OnTvId("GET", "/members"),
        OnTvId("PUT", "/members", new { userIds = Array.Empty<Guid>() }),
        OnTvId("POST", "/share-links"),
        OnTvId("GET", "/share-links"),
        // A real link of the other account, revoked through the wrong TV: TvShareLinkTests.
        new("DELETE /api/v1/tv/tvs/{id:guid}/share-links/{linkId:guid}", HttpStatusCode.NotFound,
            t => new($"/api/v1/tv/tvs/{t.Tv}/share-links/{Guid.NewGuid()}")),
        OnTvId("GET", "/cleanup-reports"),
        OnTvId("GET", "/apps"),
        OnTvId("GET", "/focus-catalog"),
        OnTv("POST", "adb/rebind", new { }),
        OnTv("POST", "layout", new { buttonSize = "large" }),
        OnTv("PUT", "layout", new { buttonSize = "large" }),
        OnTv("GET", "livre"),
        OnTv("POST", "livre/refresh"),
        OnTv("PUT", "livre/config", new { }),
        OnTv("PUT", "livre/photo"),
        OnTv("GET", "livre/photo"),
        OnTv("DELETE", "livre/photo"),
        OnTv("POST", "livre/apply"),
        OnTv("POST", "livre/install"),
        OnTv("POST", "livre/set-home", new { disableFactory = false }),
        OnTv("POST", "livre/restore", new { uninstall = true }),
        OnTv("POST", "livre/apps/visibility", new { disable = new[] { "com.exemplo.app" } }),
    ];

    /// <summary>Routes of the map left without a case, each with the written reason.</summary>
    private static readonly Dictionary<string, string> WithoutCase = new()
    {
        ["POST /api/v1/tv/share-links/accept"] =
            "It names no TV: only the secret of a link the owner created opens one, and TvShareLinkTests covers every refusal.",
    };

    private static Case OnTv(string method, string path, object? body = null) =>
        new($"{method} /api/v1/tv/{path}", HttpStatusCode.NotFound, t => new($"/api/v1/tv/{path}?tvId={t.Tv}", body));

    private static Case OnTvId(string method, string path, object? body = null) =>
        new($"{method} /api/v1/tv/tvs/{{id:guid}}{path}", HttpStatusCode.NotFound, t => new($"/api/v1/tv/tvs/{t.Tv}{path}", body));

    [Fact]
    public void EveryRouteOfTheMap_HasACase_OrAWrittenReason()
    {
        WithoutCase.Values.Should().OnlyContain(reason => !string.IsNullOrWhiteSpace(reason));
        Cases.Select(c => c.Route).Concat(WithoutCase.Keys)
            .Should().BeEquivalentTo(TvPermissionMap.Routes.Select(r => r.ToString()));
    }

    [Fact]
    public async Task NoRoute_LetsOneOrdinaryAccount_ReachTheItemsOfAnother()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var ana = await NewAccountAsync(app, "Ana", 101);
        var bruno = await NewAccountAsync(app, "Bruno", 102);
        await using var anaPc = await ConnectAsync(app, ana);
        await using var brunoPc = await ConnectAsync(app, bruno);

        // Something to steal: a schedule of the other account, its history and a permission waiting on its TV.
        using (var saved = await app.SendAsync(
            HttpMethod.Put, $"/api/v1/tv/power/schedule?tvId={bruno.Tv}",
            new { dueAtUtc = app.Time.GetUtcNow().AddHours(1), timeZone = "America/Sao_Paulo" }, bruno.Session.Login.AccessToken))
        {
            saved.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await app.ExecuteSqlAsync($"UPDATE tv.tvs SET permission_needed = true WHERE id = '{bruno.Tv}'");
        await app.SettleAsync();
        await ReceivedBeforeOwnWakeAsync(app, ana, anaPc);
        await ReceivedBeforeOwnWakeAsync(app, bruno, brunoPc);

        long version;
        await using (var db = app.Db())
        {
            version = await db.PowerSchedules.Where(s => s.TvId == bruno.Tv).Select(s => s.Version).SingleAsync(Ct);
        }

        var theirs = new Target(bruno.Tv, bruno.Shortcuts, version, bruno.Pc.Slug, app.Time.GetUtcNow());
        var nowhere = new Target(Guid.NewGuid(), [Guid.NewGuid(), Guid.NewGuid()], 987654, UnknownPc, theirs.Now);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, ana.Session);
        var ticket = await app.StreamTicketAsync(ana.Session.Login.AccessToken);
        string[] secrets = [bruno.Tv.ToString(), bruno.Name, bruno.Pc.Slug, .. bruno.Shortcuts.Select(id => id.ToString())];
        var failures = new List<string>();

        foreach (var route in Cases)
        {
            var attempts = new List<(string Label, Target Foreign, Target Missing, HttpStatusCode Expected)>
            {
                ("other account's TV", theirs, nowhere, route.Expected),
            };
            if (route.OnOwnTv is { } expected)
            {
                attempts.Add(("own TV, other account's item", theirs with { Tv = ana.Tv }, nowhere with { Tv = ana.Tv }, expected));
            }

            foreach (var (label, foreign, missing, status) in attempts)
            {
                var before = await app.TvFingerprintAsync();
                var (answer, body) = await SendAsync(app, ana, ticket, route, foreign);
                var (missingAnswer, missingBody) = await SendAsync(app, ana, ticket, route, missing);
                var after = await app.TvFingerprintAsync();
                var toOwnPc = await ReceivedBeforeOwnWakeAsync(app, ana, anaPc);
                var toOtherPc = await ReceivedBeforeOwnWakeAsync(app, bruno, brunoPc);

                var name = $"{route.Route} ({label})";
                if (answer != status || missingAnswer != status || body != missingBody)
                {
                    failures.Add($"{name}: answered {(int)answer} {body}; a missing item answers {(int)missingAnswer} {missingBody}");
                }

                if (secrets.Any(secret => body.Contains(secret, StringComparison.OrdinalIgnoreCase)))
                {
                    failures.Add($"{name}: the answer carries data of the other account");
                }

                if (before != after)
                {
                    failures.Add($"{name}: the database changed");
                }

                if (toOwnPc.Count + toOtherPc.Count > 0)
                {
                    failures.Add($"{name}: sent to the PCs [{string.Join(", ", toOwnPc)}] [{string.Join(", ", toOtherPc)}]");
                }
            }
        }

        // The assertion library prints only the first item of a list: every failing route has to show.
        Assert.True(failures.Count == 0, string.Join(Environment.NewLine, failures));
    }

    /// <summary>An ordinary account with every permission of the TV module, its own paired PC and a TV only it belongs to.</summary>
    private static async Task<Account> NewAccountAsync(TvApp app, string label, int ipSuffix)
    {
        var permissions = TvPermissionMap.Routes.Select(r => r.Permission).Distinct().ToArray();
        var session = await app.NewGuestAsync(label, permissions, ipSuffix);
        var pc = await app.PairAsync($"PC {label}");
        await using (var devices = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            await devices.Agents.Where(a => a.Slug == pc.Slug)
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, session.UserId), Ct);
        }

        var name = $"TV {label}";
        var now = app.Time.GetUtcNow();
        await using var tv = app.Db();
        var row = ConfiguredTv.Create(name, pc.Slug, isDefault: false, session.UserId, now);
        Shortcut[] shortcuts =
        [
            Shortcut.Create(row.Id, "com.exemplo.um", "Um", 0, now),
            Shortcut.Create(row.Id, "com.exemplo.dois", "Dois", 1, now),
        ];
        tv.Tvs.Add(row);
        tv.TvMembers.Add(TvMember.Create(row.Id, session.UserId, now));
        tv.Shortcuts.AddRange(shortcuts);
        await tv.SaveChangesAsync(Ct);
        return new Account(session, pc, name, row.Id, [.. shortcuts.Select(s => s.Id)]);
    }

    /// <summary>A PC that declares what the routes ask for, so that no refusal comes from a missing capability.</summary>
    private static async Task<FakeAgent> ConnectAsync(TvApp app, Account account)
    {
        var pc = await app.ConnectAsync(account.Pc);
        await pc.SendHelloAsync(
            "2.0.0", "tv.remote", "tv.kind.android", "tv.power.off.v1", "tv.permission.v1", "tv.permission.lease.v1", "tv.pair.v1",
            "tv.presence.v1", "tv.settings.open.v1", "tv.inputs.v1", "tv.discovery.v1", "tv.select.v1");
        await TvApp.WaitUntilAsync(
            () => app.Presence.Get(account.Pc.Slug)?.Capabilities.Contains("tv.select.v1", StringComparer.Ordinal) == true,
            $"capabilities of {account.Pc.Slug}");
        return pc;
    }

    private static async Task<(HttpStatusCode Status, string Body)> SendAsync(
        TvApp app, Account caller, string ticket, Case route, Target target)
    {
        var call = route.Build(target);
        var rule = TvPermissionMap.Routes.Single(r => r.ToString() == route.Route);
        var request = rule.IsStream
            ? app.OpenEventsAsync(ticket, new Uri(new Uri("https://localhost"), call.Url).Query)
            : app.SendAsync(rule.HttpMethod, call.Url, call.Body, caller.Session.Login.AccessToken);

        // A refusal answers at once. A request that did reach a PC waits for its reply on the test clock, which only moves
        // here: without this a leak would hang the test instead of failing it.
        if (await Task.WhenAny(request, Task.Delay(TimeSpan.FromSeconds(5), Ct)) != request)
        {
            await app.AdvanceWhilePendingAsync(request);
        }

        using var response = await request;

        // An accepted stream never ends: the status is enough to fail the case.
        if (rule.IsStream && response.IsSuccessStatusCode)
        {
            return (response.StatusCode, "stream opened");
        }

        var text = await response.Content.ReadAsStringAsync(Ct);
        if (text.Length > 0 && JsonNode.Parse(text) is JsonObject json)
        {
            json.Remove("traceId");
            text = json.ToJsonString();
        }

        return (response.StatusCode, text);
    }

    /// <summary>
    /// The account wakes its own TV and reads its PC up to that command: whatever was sent to the PC earlier arrives first.
    /// </summary>
    private static async Task<List<string?>> ReceivedBeforeOwnWakeAsync(TvApp app, Account account, FakeAgent pc)
    {
        using (var wake = await app.SendAsync(
            HttpMethod.Post, $"/api/v1/tv/wake?tvId={account.Tv}", bearer: account.Session.Login.AccessToken))
        {
            wake.StatusCode.Should().Be(HttpStatusCode.Accepted, "the account reaches its own TV");
        }

        var earlier = new List<string?>();
        while (true)
        {
            var type = (await TvApp.NextCommandAsync(pc)).GetProperty("type").GetString();
            if (type == "tv.wake.v1")
            {
                return earlier;
            }

            earlier.Add(type);
        }
    }
}
