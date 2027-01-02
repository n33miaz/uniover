using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Tv;

/// <summary>A TV that turns off, sleeps or starts answers with an empty or short list of apps: the remote keeps the ones it had.</summary>
[Collection(PostgresGroup.Name)]
public sealed class AppsKeptOffTests(PostgresFixture postgres) : IDisposable
{
    private static readonly (string Package, string? Label)[] _all =
        [("samsung.app.id111", "Video"), ("samsung.app.id222", "Music"), ("samsung.app.id333", "News")];

    private static readonly TimeSpan _gap = TimeSpan.FromMinutes(10);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose() => NpgsqlConnection.ClearAllPools();

    /// <summary>The access of the login ends before the minutes these tests let pass, so each read signs its own.</summary>
    private static async Task<HttpResponseMessage> ReadAsync(TvApp app, string path)
    {
        await using var identity = app.Identity();
        var owner = await identity.Users.Where(user => user.Email == app.OwnerEmail).Select(user => user.Id).SingleAsync(Ct);
        return await app.GetAsync(path, app.OtherUserToken(owner));
    }

    private static async Task<string> ShortcutsAsync(TvApp app)
    {
        using var response = await ReadAsync(app, "/api/v1/tv/shortcuts");
        return (await TvApp.JsonAsync(response)).GetRawText();
    }

    private static async Task<List<string>> InstalledAsync(TvApp app)
    {
        using var document = JsonDocument.Parse(await ShortcutsAsync(app));
        return [.. document.RootElement.EnumerateArray().Where(s => s.GetProperty("installed").GetBoolean()).Select(s => s.GetProperty("package").GetString()!)];
    }

    private static Task ListAsync(FakeAgent agent, params (string Package, string? Label)[] apps) =>
        agent.SendTextAsync(agent.Envelope("tv.apps.v1", TvApp.AppsBody(apps)));

    private static JsonObject WithIcons(params (string Package, string? Label)[] apps)
    {
        var body = TvApp.AppsBody(apps);
        byte[] png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, .. new byte[100]];
        foreach (var app in body["apps"]!.AsArray())
        {
            app!["icon"] = new JsonObject { ["mime"] = "image/png", ["data"] = Convert.ToBase64String(png) };
        }

        return body;
    }

    [Fact]
    public async Task AnEmptyList_ChangesNothing_HoweverManyTimesItComes()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.StateAsync(agent);
        await ListAsync(agent, _all);
        await app.StateAsync(agent);
        var before = await ShortcutsAsync(app);

        for (var i = 0; i < 3; i++)
        {
            await ListAsync(agent);
            await app.StateAsync(agent);
            app.Time.Advance(_gap);
        }

        (await InstalledAsync(app)).Should().HaveCount(3);
        (await ShortcutsAsync(app)).Should().Be(before);
    }

    [Fact]
    public async Task AnAppIsGone_OnlyAfterTwoListsWithoutIt_FarEnoughApart_AndComesBackToItsPlace()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.StateAsync(agent);
        await agent.SendTextAsync(agent.Envelope("tv.apps.v2", WithIcons(_all)));
        await app.StateAsync(agent);
        var before = await ShortcutsAsync(app);

        await ListAsync(agent, _all[0], _all[2]);
        await app.StateAsync(agent);
        (await InstalledAsync(app)).Should().HaveCount(3, "one list is not enough");

        app.Time.Advance(_gap - TimeSpan.FromSeconds(1));
        await ListAsync(agent, _all[0], _all[2]);
        await app.StateAsync(agent);
        (await InstalledAsync(app)).Should().HaveCount(3, "the second one came too soon to count");

        app.Time.Advance(TimeSpan.FromSeconds(1));
        await ListAsync(agent, _all[0], _all[2]);
        await app.StateAsync(agent);
        (await InstalledAsync(app)).Should().Equal(_all[0].Package, _all[2].Package);

        await ListAsync(agent, _all);
        await app.StateAsync(agent);
        (await ShortcutsAsync(app)).Should().Be(before, "position, label and icon stayed in the row");
    }

    [Fact]
    public async Task AListThatHasTheApp_StartsTheCountAgain()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.StateAsync(agent);
        await ListAsync(agent, _all);

        for (var i = 0; i < 3; i++)
        {
            await ListAsync(agent, _all[0]);
            await app.StateAsync(agent);
            app.Time.Advance(_gap);
            await ListAsync(agent, _all);
            await app.StateAsync(agent);
            app.Time.Advance(_gap);
        }

        await ListAsync(agent, _all[0]);
        await app.StateAsync(agent);
        (await InstalledAsync(app)).Should().HaveCount(3);
    }

    [Theory]
    [InlineData("off", "hot", null)]
    [InlineData("on", "hot", "standby")]
    [InlineData("on", "hot", "off")]
    [InlineData("on", "waking", null)]
    [InlineData("on", "disconnected", null)]
    [InlineData("unknown", "hot", null)]
    public async Task AListFromATvThatIsNotOn_AddsAndRenames_ButRemovesNothing(string power, string connection, string? mode)
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.StateAsync(agent);
        await ListAsync(agent, _all);

        for (var i = 0; i < 3; i++)
        {
            await app.StateAsync(agent, power, connection, mode);
            await agent.SendTextAsync(agent.Envelope("tv.apps.v2", WithIcons((_all[0].Package, "Renamed"), ("samsung.app.id444", "New"))));
            await app.StateAsync(agent, power, connection, mode);
            app.Time.Advance(_gap);
        }

        (await InstalledAsync(app)).Should().Equal(_all[0].Package, _all[1].Package, _all[2].Package, "samsung.app.id444");
        using var document = JsonDocument.Parse(await ShortcutsAsync(app));
        var first = document.RootElement[0];
        first.GetProperty("tvLabel").GetString().Should().Be("Renamed");
        first.GetProperty("iconDataUri").GetString().Should().StartWith("data:image/png");
    }

    [Fact]
    public async Task TurningOffStartingAndTurningOn_LeavesTheSameAppsOrderAndIcons()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.StateAsync(agent);
        await agent.SendTextAsync(agent.Envelope("tv.apps.v2", WithIcons(_all)));
        await app.StateAsync(agent);
        using (var document = JsonDocument.Parse(await ShortcutsAsync(app)))
        {
            var ids = document.RootElement.EnumerateArray().Select(s => s.GetProperty("id").GetGuid()).Reverse().ToArray();
            (await app.SendAsync(HttpMethod.Put, "/api/v1/tv/shortcuts/order", new { ids })).Dispose();
        }

        var before = await ShortcutsAsync(app);

        // Turning off: the TV stops answering before its state says so.
        await ListAsync(agent);
        await ListAsync(agent, _all[1]);
        await app.StateAsync(agent, "off");
        (await ShortcutsAsync(app)).Should().Be(before, "turning off");
        app.Time.Advance(_gap);
        await ListAsync(agent);
        await app.StateAsync(agent, "off", mode: "standby");
        (await ShortcutsAsync(app)).Should().Be(before, "standby");

        // Starting: a few apps answer.
        app.Time.Advance(_gap);
        await app.StateAsync(agent, "off", "waking");
        await ListAsync(agent, _all[2]);
        await app.StateAsync(agent, "on", "waking");
        (await ShortcutsAsync(app)).Should().Be(before, "starting");

        await app.StateAsync(agent);
        await agent.SendTextAsync(agent.Envelope("tv.apps.v2", WithIcons(_all)));
        await app.StateAsync(agent);
        (await ShortcutsAsync(app)).Should().Be(before, "on");
    }

    [Fact]
    public async Task AnAppThatAShortListHidBefore_ComesBackWithTheNextListThatHasIt()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        await app.StateAsync(agent);
        await ListAsync(agent, _all);
        await app.StateAsync(agent);
        var before = await ShortcutsAsync(app);
        await using (var db = app.Db())
        {
            await db.Shortcuts.ExecuteUpdateAsync(set => set.SetProperty(s => s.Installed, false), Ct);
        }

        await app.StateAsync(agent, "off");
        await ListAsync(agent, _all);
        await app.StateAsync(agent, "off");

        (await ShortcutsAsync(app)).Should().Be(before);
    }

    // ---- migration ----

    private const string BeforeMissedLists = "20270101150000_AddTvParkedOn";

    private static async Task AddRowsAsync(DbContext context, Guid tv, params (string Package, bool Installed, int HiddenAtMinute)[] rows)
    {
        for (var i = 0; i < rows.Length; i++)
        {
            var at = new DateTimeOffset(2026, 12, 20, 20, 0, 0, TimeSpan.Zero).AddMinutes(rows[i].HiddenAtMinute);
            await context.Database.ExecuteSqlAsync(
                $"""
                INSERT INTO tv.shortcuts (id, tv_id, package, tv_label, "position", enabled, installed, updated_at)
                VALUES ({Guid.CreateVersion7()}, {tv}, {rows[i].Package}, 'App', {i + 1}, true, {rows[i].Installed}, {at})
                """, Ct);
        }
    }

    [Fact]
    public async Task TheMigration_BringsBackOnlyTheAppsOfATvThatOneEmptyListHid()
    {
        var database = await postgres.CreateDatabaseAsync();
        Guid emptied = Guid.CreateVersion7(), oneByOne = Guid.CreateVersion7(), partly = Guid.CreateVersion7(), reordered = Guid.CreateVersion7();
        await using var context = TvApp.CreateContext(database.OwnerConnection);
        var migrator = context.GetService<IMigrator>();
        await migrator.MigrateAsync(BeforeMissedLists, Ct);
        await AddRowsAsync(context, emptied, ("a.one", false, 5), ("a.two", false, 5), ("a.three", false, 5));
        await AddRowsAsync(context, oneByOne, ("b.one", false, 5), ("b.two", false, 6));
        await AddRowsAsync(context, partly, ("c.one", true, 5), ("c.two", false, 5), ("c.three", false, 5));
        await AddRowsAsync(context, reordered, ("d.one", false, 5), ("d.two", false, 5));
        await context.Database.ExecuteSqlAsync(
            $"""
            INSERT INTO tv.command_audit (id, user_id, tv_id, command, detail, ok, occurred_at)
            VALUES ({Guid.CreateVersion7()}, {Guid.CreateVersion7()}, {reordered}, 'tv.shortcuts.reorder', 'count=2', true, '2026-12-20T20:05:00Z')
            """, Ct);

        await migrator.MigrateAsync(null, Ct);

        var installed = await context.Shortcuts.AsNoTracking().Where(s => s.Installed).OrderBy(s => s.Package).Select(s => s.Package).ToListAsync(Ct);
        installed.Should().Equal("a.one", "a.three", "a.two", "c.one");
    }
}
