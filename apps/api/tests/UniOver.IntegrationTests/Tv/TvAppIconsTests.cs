using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;

namespace UniOver.IntegrationTests.Tv;

/// <summary>The icon of an app belongs to the account that owns the TV, and outlives the record of the TV.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TvAppIconsTests(PostgresFixture postgres)
{
    private const string App = "com.exemplo.filmes";

    private static readonly string[] Person = ["module:tv", "tv:control", "tv:power", "tv:launch", "tv:edit-shortcuts"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static byte[] Png(byte fill)
    {
        var data = new byte[120];
        Array.Fill(data, fill);
        new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }.CopyTo(data, 0);
        return data;
    }

    private static string Uri(byte fill) => "data:image/png;base64," + Convert.ToBase64String(Png(fill));

    private static Shortcut Saved(TvApp app, Guid tvId, byte? fill, string package = App)
    {
        var shortcut = Shortcut.Create(tvId, package, "Filmes", 1, app.Time.GetUtcNow());
        if (fill is { } value)
        {
            shortcut.SetIcon(new ShortcutIcon(ShortcutIcon.Png, Png(value)), app.Time.GetUtcNow());
        }

        return shortcut;
    }

    private static async Task SaveAsync(TvApp app, params Shortcut[] shortcuts)
    {
        await using var db = app.Db();
        db.Shortcuts.AddRange(shortcuts);
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>The list as the agent sends it, and as the screen of who asks reads it once it is stored.</summary>
    private static async Task<string?> SendAsync(TvApp app, FakeAgent agent, Guid tvId, byte? fill, string label, string bearer = "")
    {
        var item = new JsonObject { ["package"] = App, ["label"] = label };
        if (fill is { } value)
        {
            item["icon"] = new JsonObject { ["mime"] = "image/png", ["data"] = Convert.ToBase64String(Png(value)) };
        }

        await agent.SendTextAsync(agent.Envelope("tv.apps.v2", new JsonObject { ["apps"] = new JsonArray(item), ["at"] = "2026-10-20T12:00:00Z" }));
        string? icon = null;
        await TvApp.WaitUntilAsync(async () =>
        {
            var listed = (await ListAsync(app, tvId, bearer)).SingleOrDefault(s => s.GetProperty("package").GetString() == App);
            icon = listed.ValueKind == JsonValueKind.Undefined ? null : listed.GetProperty("iconDataUri").GetString();
            return listed.ValueKind != JsonValueKind.Undefined && listed.GetProperty("tvLabel").GetString() == label;
        }, label);
        return icon;
    }

    private static async Task<List<JsonElement>> ListAsync(TvApp app, Guid tvId, string bearer = "")
    {
        using var response = await app.GetAsync($"/api/v1/tv/shortcuts?tvId={tvId}", bearer);
        return [.. (await TvApp.JsonAsync(response)).EnumerateArray().Select(e => e.Clone())];
    }

    private static async Task<string?> IconAsync(TvApp app, Guid tvId, string bearer = "") =>
        (await ListAsync(app, tvId, bearer)).Single(s => s.GetProperty("package").GetString() == App).GetProperty("iconDataUri").GetString();

    private static async Task RemoveAsync(TvApp app, Guid tvId, string bearer = "")
    {
        using var removed = await app.SendAsync(HttpMethod.Delete, $"{TvRouteOwnership.TvsUrl}/{tvId}", bearer: bearer);
        removed.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    private static async Task<Guid> AddAsync(TvApp app)
    {
        using var added = await app.PostAsync(TvRouteOwnership.TvsUrl, new { agentSlug = TvApp.AgentSlug, name = "TV da Sala" });
        added.IsSuccessStatusCode.Should().BeTrue();
        return await TvRouteOwnership.HouseTvAsync(app);
    }

    private static async Task<VirtualAuthenticator> ConfirmAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvRouteOwnership.PasskeyAction);
        return authenticator;
    }

    [Fact]
    public async Task ATvRemovedAndAddedAgain_HasItsIcons_AndAListWithoutIconsKeepsThem()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        (await SendAsync(app, agent, await TvRouteOwnership.HouseTvAsync(app), 9, "Antes")).Should().Be(Uri(9));

        await RemoveAsync(app, await TvRouteOwnership.HouseTvAsync(app));
        var again = await AddAsync(app);

        (await SendAsync(app, agent, again, null, "Depois")).Should().Be(Uri(9));
        (await SendAsync(app, agent, again, null, "Outra lista")).Should().Be(Uri(9));
        await using var db = app.Db();
        (await db.Shortcuts.SingleAsync(s => s.TvId == again, Ct)).IconData.Should().Equal(Png(9), "the list of the agent stores it again");
    }

    [Fact]
    public async Task AnIconFromBeforeThisVersion_IsKeptWhenItsTvIsRemoved()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmAsync(app);
        await SaveAsync(app, Saved(app, await TvRouteOwnership.HouseTvAsync(app), 9));

        await RemoveAsync(app, await TvRouteOwnership.HouseTvAsync(app));
        var again = await AddAsync(app);
        await SaveAsync(app, Saved(app, again, null));

        (await IconAsync(app, again)).Should().Be(Uri(9), "the listing reads it with no agent connected");
    }

    [Fact]
    public async Task ANewIconFromTheTv_AlwaysWins_AlsoOverTheOneOfATvRemovedLater()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmAsync(app);
        var owner = await TvRouteOwnership.AdministratorIdAsync(app);
        var other = await TvRouteOwnership.TvOfAsync(app, owner, "Quarto");
        await SaveAsync(app, Saved(app, other, 1));
        await using var agent = await app.ConnectAndWaitAsync();
        var house = await TvRouteOwnership.HouseTvAsync(app);
        (await SendAsync(app, agent, house, 2, "Um")).Should().Be(Uri(2));
        (await SendAsync(app, agent, house, 3, "Dois")).Should().Be(Uri(3));

        await RemoveAsync(app, other);
        await RemoveAsync(app, house);
        var again = await AddAsync(app);

        (await SendAsync(app, agent, again, null, "Depois")).Should().Be(Uri(3));
        (await SendAsync(app, agent, again, 4, "Novo")).Should().Be(Uri(4));
    }

    [Fact]
    public async Task AnIcon_NeverReachesTheTvOfAnotherAccount()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", Person, 230);
        var theirs = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        await TvRouteOwnership.ShareAsync(app, theirs, person.UserId);
        var second = await TvRouteOwnership.TvOfAsync(app, await TvRouteOwnership.AdministratorIdAsync(app), "Quarto");
        await TvRouteOwnership.ShareAsync(app, second, await TvRouteOwnership.AdministratorIdAsync(app));
        await SaveAsync(app, Saved(app, theirs, null), Saved(app, second, null));
        await using var agent = await app.ConnectAndWaitAsync();

        (await SendAsync(app, agent, await TvRouteOwnership.HouseTvAsync(app), 9, "Um")).Should().Be(Uri(9));

        (await IconAsync(app, second)).Should().Be(Uri(9), "it is another TV of the same account");
        (await IconAsync(app, theirs, person.Login.AccessToken)).Should().BeNull();

        await TvRouteOwnership.ShareAsync(app, second, person.UserId);
        (await IconAsync(app, second, person.Login.AccessToken)).Should().Be(Uri(9), "the icon is of the owner of the TV, whoever looks");
    }

    [Fact]
    public async Task TheIcons_AreDeletedWithTheAccount_AndKeptWhileItIsOnlyPaused()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", Person, 231);
        var tv = await TvRouteOwnership.TvOfAsync(app, person.UserId);
        await SaveAsync(app, Saved(app, tv, 9));
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);
        await RemoveAsync(app, tv, person.Login.AccessToken);
        (await KeptAsync(app)).Should().Be(1);

        await ActAsync(app, person.UserId, "pause");
        (await KeptAsync(app)).Should().Be(1);
        await ActAsync(app, person.UserId, "revoke");

        (await KeptAsync(app)).Should().Be(0);
    }

    [Fact]
    public async Task JoiningTwoRecords_GivesTheIconOfTheSource_OnlyToAnAppWithoutOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        var person = await app.NewGuestAsync("Sogro", Person, 232);
        var bearer = person.Login.AccessToken;
        using var created = await app.PostAsync(
            TvRouteOwnership.TvsUrl + "?followsJoined=true", new { name = "Sala", family = "android", deviceHash = new string('a', 64) }, bearer);
        var from = (await TvApp.JsonAsync(created)).GetProperty("id").GetGuid();
        var into = await TvRouteOwnership.TvOfAsync(app, person.UserId, "TV do PC");
        await SaveAsync(
            app, Saved(app, from, 1), Saved(app, into, null), Saved(app, from, 2, "com.exemplo.b"), Saved(app, into, 3, "com.exemplo.b"));
        await TvRouteOwnership.ConfirmWithPasswordAsync(app, person);

        using var merged = await app.SendAsync(HttpMethod.Patch, $"{TvRouteOwnership.TvsUrl}/{from}", new { sameAs = into }, bearer);

        merged.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var db = app.Db();
        var joined = await db.Shortcuts.AsNoTracking().Where(s => s.TvId == into).ToDictionaryAsync(s => s.Package, Ct);
        joined[App].IconData.Should().Equal(Png(1));
        joined[App].IconMime.Should().Be(ShortcutIcon.Png);
        joined[App].IconSha256.Should().HaveLength(Shortcut.IconSha256Length);
        joined["com.exemplo.b"].IconData.Should().Equal(Png(3), "the TV that stays keeps its own");
    }

    private static async Task ActAsync(TvApp app, Guid person, string action)
    {
        using var response = await app.PostAsync($"/api/v1/identity/guests/{person}/{action}");
        response.IsSuccessStatusCode.Should().BeTrue();
    }

    private static async Task<int> KeptAsync(TvApp app)
    {
        await using var db = app.Db();
        return await db.Database.SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM tv.app_icons").SingleAsync(Ct);
    }
}
