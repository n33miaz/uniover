using System.Net;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// The address that wakes a PC (ADR 0027): it comes in the <c>hello</c>, is kept for when the PC is off and is never shown.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class AgentWakeAddressTests(PostgresFixture postgres)
{
    private const string Mac = "3c:7c:3f:1a:2b:4d";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<FakeAgent> ConnectAsync(TransportApp app, PairedAgent pc, string? mac = null, params string[] capabilities)
    {
        var agent = await FakeAgent.ConnectAsync(app.Server, pc.Slug, pc.Token);
        await HelloAsync(agent, mac, capabilities);
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(pc.Slug)?.AgentVersion is not null, "hello");
        return agent;
    }

    private static Task HelloAsync(FakeAgent agent, string? mac, params string[] capabilities)
    {
        var hello = new JsonObject
        {
            ["agentVersion"] = "1.0.0",
            ["capabilities"] = new JsonArray([.. capabilities.Select(c => (JsonNode)JsonValue.Create(c)!)]),
        };
        if (mac is not null)
        {
            hello["wakeMac"] = mac;
        }

        return agent.SendTextAsync(agent.Envelope("agent.hello.v1", hello));
    }

    private static async Task<string?> StoredAsync(TransportApp app, Guid id)
    {
        await using var db = app.App.Db();
        return (await db.Agents.AsNoTracking().SingleAsync(a => a.Id == id, Ct)).WakeMac;
    }

    private static async Task StoreAsync(TransportApp app, Guid id)
    {
        await using var db = app.App.Db();
        await db.Agents.Where(a => a.Id == id).ExecuteUpdateAsync(set => set.SetProperty(a => a.WakeMac, Mac), Ct);
    }

    [Fact]
    public async Task TheAddressOfTheHello_IsStored_SurvivesAHelloWithoutIt_AndLeavesWithTheRevocation()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await using (var agent = await ConnectAsync(app, app.Agent, Mac.ToUpperInvariant()))
        {
            await TransportApp.WaitUntilAsync(async () => await StoredAsync(app, app.Agent.Id) == Mac, "stored address");

            // The marker after the hello without the address proves that hello was already handled.
            await HelloAsync(agent, null, "transport.keepalive.v1");
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)!.Capabilities.Count == 1, "second hello");
            await HelloAsync(agent, "3c:7c:3f:1a:2b:4e");
            await TransportApp.WaitUntilAsync(async () => await StoredAsync(app, app.Agent.Id) != Mac, "new address");
            (await StoredAsync(app, app.Agent.Id)).Should().Be("3c:7c:3f:1a:2b:4e", "never erased in between, only replaced");
        }

        using var list = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        (await list.Content.ReadAsStringAsync(Ct)).Should().Contain(app.Agent.Slug).And.NotContainEquivalentOf("3c:7c:3f");
        app.App.Logs.Lines.Should().NotContain(l => l.Contains("3c:7c:3f", StringComparison.OrdinalIgnoreCase));

        using var revoked = await app.App.SendAsync(
            HttpMethod.Post, $"/api/v1/devices/agents/{app.Agent.Id}/revoke", new { }, app.Login.AccessToken);

        revoked.StatusCode.Should().Be(HttpStatusCode.OK);
        (await StoredAsync(app, app.Agent.Id)).Should().BeNull();
    }

    [Fact]
    public async Task AHelloWithoutTheAddress_KeepsTheStoredOne()
    {
        await using var app = await TransportApp.StartAsync(postgres);
        await StoreAsync(app, app.Agent.Id);

        await using var agent = await ConnectAsync(app, app.Agent);
        await TransportApp.WaitUntilAsync(
            async () =>
            {
                await using var db = app.App.Db();
                return await db.AgentPresenceSnapshots.AnyAsync(s => s.AgentId == app.Agent.Id && s.AgentVersion == "1.0.0", Ct);
            },
            "stored hello");

        (await StoredAsync(app, app.Agent.Id)).Should().Be(Mac);
    }

    [Fact]
    public async Task TheMigration_KeepsThePairedPcs_AndAcceptsWritesThatDoNotKnowTheColumn()
    {
        var database = await postgres.CreateDatabaseAsync();
        await using var db = DevicesApp.CreateContext(database.OwnerConnection);
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261223180000_AddAgentConnectedAt", Ct);
        Task<int> InsertAsync(string slug) => db.Database.ExecuteSqlAsync(
            $"insert into devices.agents (id, slug, name, platform, created_at, paired_by) values ({Guid.CreateVersion7()}, {slug}, 'PC', 'windows', now(), {Guid.NewGuid()})",
            Ct);
        await InsertAsync("before");

        await migrator.MigrateAsync(cancellationToken: Ct);
        await InsertAsync("previous-version");

        (await db.Agents.AsNoTracking().OrderBy(a => a.Slug).Select(a => a.Slug + ":" + (a.WakeMac ?? "none")).ToListAsync(Ct))
            .Should().Equal("before:none", "previous-version:none");
        db.Database.HasPendingModelChanges().Should().BeFalse();
    }
}
