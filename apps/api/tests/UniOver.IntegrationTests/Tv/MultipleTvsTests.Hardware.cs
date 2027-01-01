using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Guests;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Domain;


namespace UniOver.IntegrationTests.Tv;

public sealed partial class MultipleTvsTests
{
    [Fact]
    public async Task HardwareReportsAllocateDistinctNamesAndPreserveTheNickname()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var owner = await ConfirmedOwnerAsync(app);
        var first = await BindDefaultAsync(app);
        var paired = await app.PairAsync("Second computer");
        var second = await CreateTvAsync(app, paired.Slug, "Den");
        await using var left = await app.ConnectAndWaitAsync();
        await using var right = await app.ConnectAsync(paired);
        await right.SendHelloAsync("2.0.0", "tv.remote", "tv.kind.android");
        var report = TvApp.StateBody();
        report["brand"] = "TCL";
        report["model"] = "S65A";
        await Task.WhenAll(left.SendTextAsync(left.Envelope("tv.state.v1", report.DeepClone().AsObject())),
            right.SendTextAsync(right.Envelope("tv.state.v1", report)));
        await TvApp.WaitUntilAsync(async () =>
        {
            await using var read = app.Db();
            return await read.Tvs.CountAsync(t => t.Brand == "TCL", Ct) == 2;
        }, "both TVs identified");
        using var response = await app.GetAsync("/api/v1/tv/tvs");
        var items = (await TvApp.JsonAsync(response)).GetProperty("items").EnumerateArray().ToArray();
        items.Select(t => t.GetProperty("standardName").GetString()).Should().BeEquivalentTo(["TCL", "TCL 2"]);
        var named = items.Single(t => t.GetProperty("id").GetGuid() == second);
        named.GetProperty("nickname").GetString().Should().Be("Den");
        named.GetProperty("name").GetString().Should().Be("Den");
        var unnamed = items.Single(t => t.GetProperty("id").GetGuid() == first);
        unnamed.GetProperty("name").GetString().Should().Be(unnamed.GetProperty("standardName").GetString());
        unnamed.GetProperty("model").GetString().Should().Be("S65A");
    }

    [Theory]
    [InlineData("Den", "Den", "Den")]
    [InlineData("TV", null, "Samsung")]
    public async Task NameMigrationUsesStoredSamsungInfoAndPreservesExistingNames(string stored, string? nickname, string shown)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var owner = await ConfirmedOwnerAsync(app);
        var id = await BindDefaultAsync(app);
        await using var db = app.Db();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261204041755_AddInbox", Ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE tv.tvs SET name = {stored} WHERE id = {id}", Ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO devices.agent_presence_snapshots (agent_id, tv_kind, rolled_back)
            SELECT id, 'samsung', false FROM devices.agents WHERE slug = {app.Agent.Slug}
            ON CONFLICT (agent_id) DO UPDATE SET tv_kind = 'samsung'
            """, Ct);
        await migrator.MigrateAsync(null, Ct);
        var tv = await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == id, Ct);
        (tv.Brand, tv.StandardName, tv.Nickname, tv.Name).Should().Be(("Samsung", "Samsung", nickname, shown));
    }

    [Theory]
    [InlineData("android", null, ConfiguredTv.DefaultName)]
    [InlineData(null, "Samsung", "Samsung")]
    public async Task NameMigrationLetsTheAgentDeclaredKindWinOverShortcutEvidence(string? kind, string? brand, string shown)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var owner = await ConfirmedOwnerAsync(app);
        var id = await BindDefaultAsync(app);
        await using var db = app.Db();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261204041755_AddInbox", Ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO tv.shortcuts (id, tv_id, package, "position", enabled, installed, updated_at)
            VALUES ({Guid.CreateVersion7()}, {id}, 'samsung.app.netflix', 1, true, true, now())
            """, Ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO devices.agent_presence_snapshots (agent_id, tv_kind, rolled_back)
            SELECT id, {kind}, false FROM devices.agents WHERE slug = {app.Agent.Slug}
            ON CONFLICT (agent_id) DO UPDATE SET tv_kind = EXCLUDED.tv_kind
            """, Ct);
        await migrator.MigrateAsync(null, Ct);
        var tv = await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == id, Ct);
        (tv.Brand, tv.Name).Should().Be((brand, shown));
    }

    [Theory]
    [InlineData("Den", "Den", "Den")]
    [InlineData("TV", null, "Samsung")]
    public async Task NameMigrationRoundTripRestoresTheStoredNameWithoutInventingANickname(string stored, string? nickname, string shown)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var owner = await ConfirmedOwnerAsync(app);
        var id = await BindDefaultAsync(app);
        await using var db = app.Db();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261204041755_AddInbox", Ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"UPDATE tv.tvs SET name = {stored} WHERE id = {id}", Ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO devices.agent_presence_snapshots (agent_id, tv_kind, rolled_back)
            SELECT id, 'samsung', false FROM devices.agents WHERE slug = {app.Agent.Slug}
            ON CONFLICT (agent_id) DO UPDATE SET tv_kind = 'samsung'
            """, Ct);
        await migrator.MigrateAsync(null, Ct);
        await migrator.MigrateAsync("20261204041755_AddInbox", Ct);
        var restored = await db.Database.SqlQuery<string>($"SELECT name AS \"Value\" FROM tv.tvs WHERE id = {id}").SingleAsync(Ct);
        restored.Should().Be(stored);
        await migrator.MigrateAsync(null, Ct);
        var tv = await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == id, Ct);
        (tv.Nickname, tv.Name).Should().Be((nickname, shown));
    }

    [Fact]
    public async Task HardwareLabelsAtTheContractLimitAreStoredOutsideTheBasicPlane()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var owner = await ConfirmedOwnerAsync(app);
        var id = await BindDefaultAsync(app);
        await using var agent = await app.ConnectAndWaitAsync();
        var brand = string.Concat(Enumerable.Repeat("\U00020000", ConfiguredTv.BrandMax));
        var model = string.Concat(Enumerable.Repeat("\U00020000", ConfiguredTv.ModelMax));
        var report = TvApp.StateBody();
        report["brand"] = brand;
        report["model"] = model;
        await agent.SendTextAsync(agent.Envelope("tv.state.v1", report));
        await TvApp.WaitUntilAsync(async () =>
        {
            await using var read = app.Db();
            return await read.Tvs.AnyAsync(t => t.Id == id && t.Brand != null && t.Model != null, Ct);
        }, "TV identified");
        await using var db = app.Db();
        var tv = await db.Tvs.AsNoTracking().SingleAsync(t => t.Id == id, Ct);
        (tv.Brand, tv.Model, tv.Name).Should().Be((brand, model, brand));
    }

    [Fact]
    public async Task HardwareNameReachesTheCachedDefaultTvConfig()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var owner = await ConfirmedOwnerAsync(app);
        await BindDefaultAsync(app);
        (await ConfigNameAsync(app)).Should().Be(ConfiguredTv.DefaultName);
        await using var agent = await app.ConnectAndWaitAsync();
        var report = TvApp.StateBody();
        report["brand"] = "TCL";
        await agent.SendTextAsync(agent.Envelope("tv.state.v1", report));
        await TvApp.WaitUntilAsync(async () =>
        {
            await using var read = app.Db();
            return await read.Tvs.AnyAsync(t => t.IsDefault && t.Brand == "TCL", Ct);
        }, "TV identified");
        using var list = await app.GetAsync("/api/v1/tv/tvs");
        var listed = (await TvApp.JsonAsync(list)).GetProperty("items").EnumerateArray().Single().GetProperty("name").GetString();
        listed.Should().Be("TCL");
        await TvApp.WaitUntilAsync(async () => await ConfigNameAsync(app) == listed, "config shows the listed name");
    }

    private static async Task<string?> ConfigNameAsync(TvApp app)
    {
        using var response = await app.GetAsync("/api/v1/tv/config");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await TvApp.JsonAsync(response)).GetProperty("name").GetString();
    }

}
