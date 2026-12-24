using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

/// <summary>What the classes below share: PCs and TVs of a given account, and the two confirmations.</summary>
internal static class TvRouteOwnership
{
    public const string TvsUrl = "/api/v1/tv/tvs";
    public const string PasswordAction = "devices.pair-self";
    public const string PasskeyAction = "tv.bind-agent";

    public static readonly string[] TvOnly = ["module:tv"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static async Task<List<Guid>> MembersAsync(TvApp app, Guid tvId)
    {
        await using var db = app.Db();
        return await db.TvMembers.Where(m => m.TvId == tvId).Select(m => m.UserId).ToListAsync(Ct);
    }

    public static async Task<PairedAgent> PcOfAsync(TvApp app, Guid accountId, string name)
    {
        var pc = await app.PairAsync(name);
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        await devices.Agents.Where(a => a.Slug == pc.Slug).ExecuteUpdateAsync(set => set.SetProperty(a => a.PairedBy, accountId), Ct);
        return pc;
    }

    /// <summary>A TV on a PC of the account, with no membership for anyone.</summary>
    public static async Task<Guid> TvOfAsync(TvApp app, Guid accountId, string name = "TV do Sogro")
    {
        var pc = await PcOfAsync(app, accountId, "PC " + name);
        await using var db = app.Db();
        var tv = ConfiguredTv.Create(name, pc.Slug, isDefault: false, accountId, DateTimeOffset.UtcNow);
        db.Tvs.Add(tv);
        await db.SaveChangesAsync(Ct);
        app.Services.GetRequiredService<ITvAgentResolver>().Invalidate();
        return tv.Id;
    }

    public static async Task<Guid> AdministratorIdAsync(TvApp app)
    {
        await using var devices = DevicesApp.CreateContext(app.Database.OwnerConnection);
        return await devices.Agents.Where(a => a.Slug == TvApp.AgentSlug).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    public static async Task<Guid> HouseTvAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Tvs.Where(t => t.AgentSlug == TvApp.AgentSlug).Select(t => t.Id).SingleAsync(Ct);
    }

    public static async Task ShareAsync(TvApp app, Guid tvId, Guid userId)
    {
        await using var db = app.Db();
        db.TvMembers.Add(TvMember.Create(tvId, userId, DateTimeOffset.UtcNow));
        await db.SaveChangesAsync(Ct);
    }

    public static async Task<ConfiguredTv?> ReadAsync(TvApp app, Guid tvId)
    {
        await using var db = app.Db();
        return await db.Tvs.AsNoTracking().SingleOrDefaultAsync(t => t.Id == tvId, Ct);
    }

    public static async Task ConfirmWithPasswordAsync(TvApp app, GuestSession person)
    {
        using var response = await app.PostAsync(
            "/api/v1/identity/step-up/password", new { action = PasswordAction, password = person.Password }, person.Login.AccessToken);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    public static async Task ShouldAskForAsync(HttpResponseMessage response, string action)
    {
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var problem = await TvApp.JsonAsync(response);
        problem.GetProperty("code").GetString().Should().Be("step_up_required");
        problem.GetProperty("action").GetString().Should().Be(action);
        problem.GetProperty("type").GetString().Should().EndWith("step-up-required");
    }

    /// <summary>Every route that manages one TV. None may tell a TV of somebody else from one that does not exist.</summary>
    public static IReadOnlyList<(string Method, string Url, object? Body)> ManagementRoutes(Guid tv) =>
    [
        ("PATCH", $"tvs/{tv}", new { name = "Outro nome" }),
        ("PATCH", $"tvs/{tv}", new { autoMaintenanceEnabled = true }),
        ("PATCH", $"tvs/{tv}", new { agentSlug = TvApp.AgentSlug }),
        ("DELETE", $"tvs/{tv}", null),
        ("GET", $"tvs/{tv}/members", null),
        ("PUT", $"tvs/{tv}/members", new { userIds = Array.Empty<Guid>() }),
        ("POST", $"tvs/{tv}/share-links", null),
        ("GET", $"tvs/{tv}/share-links", null),
        ("DELETE", $"tvs/{tv}/share-links/{Guid.NewGuid()}", null),
        ("PATCH", $"tvs/{tv}", new { sameAs = Guid.NewGuid() }),
        ("GET", $"tvs/{tv}/cleanup-reports", null),
        ("GET", $"tvs/{tv}/apps", null),
        ("GET", $"tvs/{tv}/focus-catalog", null),
        ("POST", $"adb/rebind?tvId={tv}", new { }),
        ("GET", $"livre?tvId={tv}", null),
        ("POST", $"livre/refresh?tvId={tv}", null),
        ("PUT", $"livre/config?tvId={tv}", new { }),
        ("PUT", $"livre/photo?tvId={tv}", null),
        ("GET", $"livre/photo?tvId={tv}", null),
        ("DELETE", $"livre/photo?tvId={tv}", null),
        ("POST", $"livre/apply?tvId={tv}", null),
        ("POST", $"livre/install?tvId={tv}", null),
        ("POST", $"livre/set-home?tvId={tv}", new { disableFactory = false }),
        ("POST", $"livre/restore?tvId={tv}", new { uninstall = true }),
        ("POST", $"livre/apps/visibility?tvId={tv}", new { disable = new[] { "com.exemplo.app" } }),
    ];

    /// <summary>The body as sent, except for the trace id, which is new in every answer of the API.</summary>
    public static async Task<string> BodyAsync(HttpResponseMessage response) =>
        System.Text.RegularExpressions.Regex.Replace(await response.Content.ReadAsStringAsync(Ct), "\"traceId\":\"[^\"]*\"", string.Empty);

    /// <summary>Status, content type and body of the answer about the TV are the ones of an id that was never created.</summary>
    public static async Task ShouldAnswerAsUnknownAsync(TvApp app, Guid tv, string? bearer)
    {
        var unknown = ManagementRoutes(Guid.NewGuid());
        var routes = ManagementRoutes(tv);
        for (var i = 0; i < routes.Count; i++)
        {
            var label = $"{routes[i].Method} {routes[i].Url}";
            using var actual = await app.SendAsync(new HttpMethod(routes[i].Method), "/api/v1/tv/" + routes[i].Url, routes[i].Body, bearer);
            using var expected = await app.SendAsync(new HttpMethod(unknown[i].Method), "/api/v1/tv/" + unknown[i].Url, unknown[i].Body, bearer);
            actual.StatusCode.Should().Be(HttpStatusCode.NotFound, label);
            expected.StatusCode.Should().Be(HttpStatusCode.NotFound, label);
            actual.Content.Headers.ContentType.Should().Be(expected.Content.Headers.ContentType, label);
            (await BodyAsync(actual)).Should().Be(await BodyAsync(expected), label);
        }
    }
}

/// <summary>The administrator role opens no TV: being given one lets them use it, not manage it (ADR 0043, step e).</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvRoleOpensNoTvTests(PostgresFixture postgres)
{
    [Theory]
    [InlineData(false, 150)]
    [InlineData(true, 151)]
    public async Task TheAdministrator_ManagesNoTvOfAnotherAccount_EvenWithThePasskey(bool shared, int ip)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, ip);
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        if (shared)
        {
            await TvRouteOwnership.ShareAsync(app, tv, await TvRouteOwnership.AdministratorIdAsync(app));
        }

        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);

        await TvRouteOwnership.ShouldAnswerAsUnknownAsync(app, tv, bearer: "");

        (await TvRouteOwnership.ReadAsync(app, tv))!.Name.Should().Be("TV do Sogro");
        using var state = await app.GetAsync($"/api/v1/tv/state?tvId={tv}");
        state.StatusCode.Should().Be(shared ? HttpStatusCode.OK : HttpStatusCode.NotFound, "who was given a TV still uses it");
    }

    [Fact]
    public async Task ThePcOfATv_IsNamedOnlyToTheAccountThatOwnsIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewHouseGuestAsync("Sogro", TvRouteOwnership.TvOnly, 152);
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        await TvRouteOwnership.ShareAsync(app, tv, await TvRouteOwnership.AdministratorIdAsync(app));
        var house = await TvRouteOwnership.HouseTvAsync(app);

        (await NamedAsync("")).Should().Equal(house);
        (await NamedAsync(person.Login.AccessToken)).Should().Equal(tv);

        async Task<List<Guid>> NamedAsync(string bearer)
        {
            using var response = await app.GetAsync(TvRouteOwnership.TvsUrl, bearer);
            var items = (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().ToList();
            items.Should().HaveCount(2);
            return [.. items.Where(i => i.GetProperty("agentSlug").GetString() is not null).Select(i => i.GetProperty("id").GetGuid())];
        }
    }
}

/// <summary>Whoever owns a TV renames and adjusts it: the administrator with the passkey, the other accounts with no confirmation.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOwnerAdjustsOwnTvTests(PostgresFixture postgres)
{
    [Fact]
    public async Task AGuest_RenamesAndAdjustsTheirOwnTv_WithoutConfirmation()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 153);
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        var slug = (await TvRouteOwnership.ReadAsync(app, tv))!.AgentSlug;

        // Repeating the PC the TV already has is not a move.
        using var renamed = await app.SendAsync(
            HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", new { name = "TV do Quarto", agentSlug = slug }, person.Login.AccessToken);
        renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        using var adjusted = await app.SendAsync(
            HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", new { allowBackgroundAppClosing = true }, person.Login.AccessToken);
        adjusted.StatusCode.Should().Be(HttpStatusCode.OK);

        var saved = (await TvRouteOwnership.ReadAsync(app, tv))!;
        saved.Name.Should().Be("TV do Quarto");
        saved.AllowBackgroundAppClosing.Should().BeTrue();

        foreach (var url in new[] { $"tvs/{tv}/members", $"tvs/{tv}/cleanup-reports", $"tvs/{tv}/apps", $"tvs/{tv}/focus-catalog", $"livre?tvId={tv}" })
        {
            using var read = await app.GetAsync("/api/v1/tv/" + url, person.Login.AccessToken);
            read.StatusCode.Should().Be(HttpStatusCode.OK, url);
        }
    }

    [Fact]
    public async Task TheAdministrator_RenamesAndAdjustsTheirOwnTv_OnlyAfterThePasskey()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var tv = await TvRouteOwnership.HouseTvAsync(app);
        var before = (await TvRouteOwnership.ReadAsync(app, tv))!;
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        object[] changes = [new { name = "TV do Quarto", agentSlug = before.AgentSlug }, new { allowBackgroundAppClosing = true }];

        foreach (var change in changes)
        {
            using var refused = await app.SendAsync(HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", change);
            await TvRouteOwnership.ShouldAskForAsync(refused, TvRouteOwnership.PasskeyAction);
        }

        var untouched = (await TvRouteOwnership.ReadAsync(app, tv))!;
        untouched.Name.Should().Be(before.Name);
        untouched.AllowBackgroundAppClosing.Should().BeFalse();
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);

        foreach (var change in changes)
        {
            using var accepted = await app.SendAsync(HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{tv}", change);
            accepted.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var saved = (await TvRouteOwnership.ReadAsync(app, tv))!;
        saved.Name.Should().Be("TV do Quarto");
        saved.AllowBackgroundAppClosing.Should().BeTrue();
    }

    [Theory]
    [InlineData(false, 154)]
    [InlineData(true, 155)]
    public async Task AGuest_ManagesNoTvOfAnotherAccount_SharedOrNot(bool shared, int ip)
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, ip);
        await TvRouteOwnership.TvOfAsync(app, person.UserId);
        var house = await TvRouteOwnership.HouseTvAsync(app);
        if (shared)
        {
            await TvRouteOwnership.ShareAsync(app, house, person.UserId);
        }

        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        await TvRouteOwnership.ShouldAnswerAsUnknownAsync(app, house, person.Login.AccessToken);
    }
}

/// <summary>Adding, moving, deleting and changing members ask for the confirmation of the account: password, or passkey for the administrator.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOwnerConfirmationTests(PostgresFixture postgres)
{
    [Fact]
    public async Task AGuest_AddsMovesUnsharesAndDeletesTheirOwnTv_OnlyAfterThePassword()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 156);
        var bearer = person.Login.AccessToken;
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        var before = (await TvRouteOwnership.ReadAsync(app, tv))!.AgentSlug;
        var target = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC novo");
        var spare = await TvRouteOwnership.PcOfAsync(app, person.UserId, "PC reserva");
        await TvRouteOwnership.ShareAsync(app, tv, await TvRouteOwnership.AdministratorIdAsync(app));

        (string Method, string Url, object? Body, HttpStatusCode Done)[] steps =
        [
            ("POST", TvRouteOwnership.TvsUrl, new { agentSlug = spare.Slug, name = "TV nova" }, HttpStatusCode.OK),
            ("PATCH", $"{TvRouteOwnership.TvsUrl}/{tv}", new { agentSlug = target.Slug }, HttpStatusCode.OK),
            ("PUT", $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds = Array.Empty<Guid>() }, HttpStatusCode.OK),
            ("DELETE", $"{TvRouteOwnership.TvsUrl}/{tv}", null, HttpStatusCode.NoContent),
        ];

        foreach (var (method, url, body, _) in steps)
        {
            using var refused = await app.SendAsync(new HttpMethod(method), url, body, bearer);
            await TvRouteOwnership.ShouldAskForAsync(refused, TvRouteOwnership.PasswordAction);
        }

        (await TvRouteOwnership.ReadAsync(app, tv))!.AgentSlug.Should().Be(before, "nothing is written before the confirmation");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        foreach (var (method, url, body, done) in steps)
        {
            using var accepted = await app.SendAsync(new HttpMethod(method), url, body, bearer);
            accepted.StatusCode.Should().Be(done, $"{method} {url}");
        }

        (await TvRouteOwnership.ReadAsync(app, tv)).Should().BeNull();
    }

    [Fact]
    public async Task TheAdministrator_KeepsThePasskey_ToAddMoveShareAndDelete()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var administrator = await TvRouteOwnership.AdministratorIdAsync(app);
        var tv = await TvRouteOwnership.TvOfAsync(app, administrator, "TV da Varanda");
        var target = await TvRouteOwnership.PcOfAsync(app, administrator, "PC novo");
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);

        (string Method, string Url, object? Body)[] steps =
        [
            ("POST", TvRouteOwnership.TvsUrl, new { agentSlug = target.Slug, name = "TV nova" }),
            ("PATCH", $"{TvRouteOwnership.TvsUrl}/{tv}", new { agentSlug = target.Slug }),
            ("PUT", $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds = Array.Empty<Guid>() }),
            ("DELETE", $"{TvRouteOwnership.TvsUrl}/{tv}", null),
        ];
        foreach (var (method, url, body) in steps)
        {
            using var refused = await app.SendAsync(new HttpMethod(method), url, body);
            await TvRouteOwnership.ShouldAskForAsync(refused, TvRouteOwnership.PasskeyAction);
        }

        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);

        using var moved = await app.SendAsync(HttpMethod.Patch, steps[1].Url, steps[1].Body);
        moved.StatusCode.Should().Be(HttpStatusCode.OK);
        using var deleted = await app.SendAsync(HttpMethod.Delete, steps[3].Url);
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [Fact]
    public async Task AGuest_AddsNoTvOnThePcOfAnotherAccount_EvenAfterThePassword()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 157);
        var foreign = await TvRouteOwnership.PcOfAsync(app, await TvRouteOwnership.AdministratorIdAsync(app), "PC da Sala");
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        using var refused = await app.PostAsync(TvRouteOwnership.TvsUrl, new { agentSlug = foreign.Slug, name = "TV" }, person.Login.AccessToken);

        refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }
}

/// <summary>Who has a TV: the administrator picks accounts for their own TVs; the other owners only remove people.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvOwnerMembersTests(PostgresFixture postgres)
{
    [Fact]
    public async Task AGuest_OnlyRemovesPeopleFromTheirOwnTv_AndLearnsNothingAboutAccounts()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 158);
        var outsider = await app.NewGuestAsync("Vizinha", TvRouteOwnership.TvOnly, 159);
        var stays = await app.NewGuestAsync("Neta", TvRouteOwnership.TvOnly, 160);
        var leaves = await TvRouteOwnership.AdministratorIdAsync(app);
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        await TvRouteOwnership.ShareAsync(app, tv, stays.UserId);
        await TvRouteOwnership.ShareAsync(app, tv, leaves);
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        // Each request also drops a member: a refused one writes neither half.
        using var existing = await PutAsync(stays.UserId, outsider.UserId);
        using var unknown = await PutAsync(stays.UserId, Guid.NewGuid());

        existing.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        unknown.StatusCode.Should().Be(existing.StatusCode);
        unknown.Content.Headers.ContentType.Should().Be(existing.Content.Headers.ContentType);
        (await TvRouteOwnership.BodyAsync(unknown)).Should().Be(await TvRouteOwnership.BodyAsync(existing));
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().BeEquivalentTo([stays.UserId, leaves]);

        using var removed = await PutAsync(stays.UserId);
        removed.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().Equal(stays.UserId);

        // Who was removed is not a member any more, so putting them back is refused too.
        using var again = await PutAsync(stays.UserId, leaves);
        again.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().Equal(stays.UserId);

        Task<HttpResponseMessage> PutAsync(params Guid[] userIds) => app.SendAsync(
            HttpMethod.Put, $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds }, person.Login.AccessToken);
    }

    [Fact]
    public async Task TheAdministrator_AddsPeopleToTheirOwnTv_AfterThePasskey()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", TvRouteOwnership.TvOnly, 161);
        var tv = await TvRouteOwnership.TvOfAsync(app, await TvRouteOwnership.AdministratorIdAsync(app), "TV da Varanda");
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);

        using var refused = await PutAsync();
        await TvRouteOwnership.ShouldAskForAsync(refused, TvRouteOwnership.PasskeyAction);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().BeEmpty();

        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);
        using var added = await PutAsync();
        added.StatusCode.Should().Be(HttpStatusCode.OK);
        (await TvRouteOwnership.MembersAsync(app, tv)).Should().Equal(person.UserId);

        Task<HttpResponseMessage> PutAsync() => app.SendAsync(
            HttpMethod.Put, $"{TvRouteOwnership.TvsUrl}/{tv}/members", new { userIds = new[] { person.UserId } });
    }
}
