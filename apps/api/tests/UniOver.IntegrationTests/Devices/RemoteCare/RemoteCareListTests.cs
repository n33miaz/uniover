using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Adapters;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.ListAgents;
using UniOver.Modules.Devices.Features.RemoteCare;

namespace UniOver.IntegrationTests.Devices.RemoteCare;

/// <summary>
/// Testes da listagem de agentes: detalhes do computador, tempo ligado, estado da atualização e rollback.
/// </summary>
public sealed class RemoteCareListTests : RemoteCareTestBase
{
    private readonly PostgresFixture _postgres;

    public RemoteCareListTests(PostgresFixture postgres)
    {
        _postgres = postgres;
    }

    // ---- lista ----

    [Fact]
    public async Task List_ShowsWhatTheHelloToldAboutTheComputer_AndNothingBeforeIt()
    {
        await using var app = await TransportApp.StartAsync(_postgres);

        using var before = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        var quiet = (await DevicesApp.JsonAsync(before)).EnumerateArray().Single();
        quiet.GetProperty("connected").GetBoolean().Should().BeFalse();
        quiet.GetProperty("agentVersion").ValueKind.Should().Be(JsonValueKind.Null);
        quiet.GetProperty("canReadLogs").GetBoolean().Should().BeFalse();

        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Logs, Maintenance, "tv.remote", "tv.kind.android");
        using var after = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        var item = (await DevicesApp.JsonAsync(after)).EnumerateArray().Single();

        item.GetProperty("connected").GetBoolean().Should().BeTrue();
        item.GetProperty("agentVersion").GetString().Should().Be("0.1.0");
        item.GetProperty("agentBuild").GetString().Should().Be("3f2a9c1d4e5b");
        item.GetProperty("os").GetString().Should().Be("Windows 11 (10.0.26200)");
        item.GetProperty("tvKind").GetString().Should().Be("android");
        item.GetProperty("tvHost").GetString().Should().Be("192.168.0.20");
        item.GetProperty("canReadLogs").GetBoolean().Should().BeTrue();
        item.GetProperty("canMaintain").GetBoolean().Should().BeTrue();
        item.GetProperty("lastSeenAt").ValueKind.Should().Be(JsonValueKind.String);
    }

    [Fact]
    public async Task List_ShowsSinceWhenTheComputerIsOn_OnlyWhileConnected_AndNeverStoresIt()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        var agent = await app.ConnectAsync();
        JsonObject Hello(long uptimeSeconds) => new()
        {
            ["agentVersion"] = "0.1.0+3f2a9c1d4e5b",
            ["capabilities"] = new JsonArray(JsonValue.Create("transport.keepalive.v1")),
            ["os"] = "Windows 11 (10.0.26200)",
            ["uptimeSeconds"] = uptimeSeconds,
        };

        async Task<DateTimeOffset?> SnapshotLastSeenAsync()
        {
            await using var db = app.App.Db();
            return await db.AgentPresenceSnapshots.Where(x => x.AgentId == app.Agent.Id).Select(x => x.LastSeenAt).SingleOrDefaultAsync(Ct);
        }

        // Os quadros andam em ordem: o batimento visto depois do hello quer dizer que o resumo dele já foi tratado.
        async Task SendHelloAndSettleAsync(long uptimeSeconds)
        {
            var at = app.App.Time.GetUtcNow();
            var expected = at.AddTicks(-(at.Ticks % TimeSpan.TicksPerSecond)).AddSeconds(-uptimeSeconds);
            await agent.SendTextAsync(agent.Envelope("agent.hello.v1", Hello(uptimeSeconds)));
            // Espera o valor exato antes de mexer no relógio: o hello tratado depois do avanço daria outro "ligado desde".
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Host?.BootedAt == expected, "hello processado");
            app.App.Time.Advance(TimeSpan.FromSeconds(1));
            await agent.SendTextAsync(agent.Envelope("agent.keepalive.v1", new JsonObject()));
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.LastMessageAt > at, "batimento depois do hello");
        }

        var firstAt = app.App.Time.GetUtcNow();
        await SendHelloAndSettleAsync(5400);
        await TransportApp.WaitUntilAsync(async () => await SnapshotLastSeenAsync() is not null, "resumo do primeiro hello gravado");
        var storedAfterFirst = await SnapshotLastSeenAsync();
        var firstBoot = app.Presence.Get(app.Agent.Slug)!.Host!.BootedAt!.Value;

        using (var connected = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken))
        {
            var item = (await DevicesApp.JsonAsync(connected)).EnumerateArray().Single();
            var expected = firstAt.AddTicks(-(firstAt.Ticks % TimeSpan.TicksPerSecond)).AddSeconds(-5400);
            item.GetProperty("bootedAt").GetDateTimeOffset().Should().Be(expected, "o relógio da API menos o tempo ligado");
        }

        // O hello de 5 em 5 minutos com o tempo ligado um segundo adiante do relógio: só esse número mudou, nada é gravado.
        app.App.Time.Advance(TimeSpan.FromMinutes(5));
        await SendHelloAndSettleAsync(5400 + 1 + 1 + 300);
        app.Presence.Get(app.Agent.Slug)!.Host!.BootedAt.Should().Be(firstBoot.AddSeconds(-1), "a memória guarda o valor do último hello");
        (await SnapshotLastSeenAsync()).Should().Be(storedAfterFirst, "só o tempo ligado mudou: o resumo persistido não é reescrito");

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "agente desconectado");
        using var disconnected = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        var offline = (await DevicesApp.JsonAsync(disconnected)).EnumerateArray().Single();
        offline.GetProperty("bootedAt").ValueKind.Should().Be(JsonValueKind.Null, "desconectado, o tempo ligado não diz nada");
        offline.GetProperty("os").GetString().Should().Be("Windows 11 (10.0.26200)");
    }

    [Fact]
    public async Task List_WhenDisconnected_UsesTheLastKnownDetailsAfterPresenceRestarts()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        var agent = await ConnectWithUpdateAsync(app, UpdateState("failed", Newer, Previous, "sem acesso ao pacote"), Logs, Maintenance);
        await TransportApp.WaitUntilAsync(async () =>
        {
            await using var check = app.App.Db();
            return await check.AgentPresenceSnapshots.AnyAsync(
                x => x.AgentId == app.Agent.Id && x.UpdateOutcome == "failed", Ct);
        }, "estado de atualização persistido");
        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(
            () => app.Presence.Get(app.Agent.Slug)?.Connected == false,
            "agente desconectado");

        await using var db = app.App.Db();
        var restartedPresence = new InMemoryPresenceStore(
            app.App.Time,
            Options.Create(new DevicesTransportOptions()));
        var handler = new ListAgentsHandler(
            db,
            restartedPresence,
            new PublishedBuild(null, app.App.Time.GetUtcNow()));

        var item = (await handler.HandleAsync(Ct)).Single();
        item.Connected.Should().BeFalse();
        item.LastSeenAt.Should().NotBeNull();
        item.AgentVersion.Should().Be("0.1.0");
        item.AgentBuild.Should().Be("3f2a9c1d4e5b");
        item.Os.Should().Be("Windows 11 (10.0.26200)");
        item.Update!.State.Should().Be("failed");
        item.Update.PreviousSha.Should().Be(Previous);
    }

    [Fact]
    public async Task List_KeepsEachComputersLastKnownDetailsApart()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        var other = await app.PairAnotherAsync("Outro PC");
        await using (var agent = await ConnectWithUpdateAsync(app, UpdateState("failed", Newer, Previous, "sem acesso ao pacote"), Logs, Maintenance))
        {
            await TransportApp.WaitUntilAsync(async () =>
            {
                await using var check = app.App.Db();
                return await check.AgentPresenceSnapshots.AnyAsync(
                    x => x.AgentId == app.Agent.Id && x.UpdateOutcome == "failed", Ct);
            }, "estado de atualização persistido");
        }

        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "agente desconectado");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        var items = (await DevicesApp.JsonAsync(response)).EnumerateArray().ToList();
        var first = items.Single(x => x.GetProperty("id").GetGuid() == app.Agent.Id);
        var second = items.Single(x => x.GetProperty("id").GetGuid() == other.Id);

        first.GetProperty("agentVersion").GetString().Should().Be("0.1.0");
        first.GetProperty("update").GetProperty("state").GetString().Should().Be("failed");
        first.GetProperty("lastSeenAt").ValueKind.Should().Be(JsonValueKind.String);
        second.GetProperty("agentVersion").ValueKind.Should().Be(JsonValueKind.Null);
        second.GetProperty("update").ValueKind.Should().Be(JsonValueKind.Null);
        second.GetProperty("lastSeenAt").ValueKind.Should().Be(JsonValueKind.Null);
    }

    [Fact]
    public async Task Presence_ARevokedComputerKeepsTheLastSummaryItHadBeforeRevocation()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        var seenAt = app.App.Time.GetUtcNow();
        var agent = await ConnectWithUpdateAsync(app, UpdateState("up_to_date", Installed), Logs, Maintenance);
        await TransportApp.WaitUntilAsync(async () =>
        {
            await using var check = app.App.Db();
            return await check.AgentPresenceSnapshots.AnyAsync(
                x => x.AgentId == app.Agent.Id && x.UpdateOutcome == "up_to_date", Ct);
        }, "resumo persistido");

        app.App.Time.Advance(TimeSpan.FromMinutes(5));
        using (var revoke = await app.App.RevokeRawAsync(app.Login, app.Agent.Id))
        {
            revoke.EnsureSuccessStatusCode();
        }

        // A revogação fecha a conexão pelo servidor.
        await agent.WaitForCloseAsync();
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "agente fora do ar");
        await agent.DisposeAsync();

        // A queda causada pela revogação não pode gravar um "visto por último" depois da revogação.
        await Task.Delay(300, Ct);
        await using var db = app.App.Db();
        var snapshot = await db.AgentPresenceSnapshots.SingleAsync(x => x.AgentId == app.Agent.Id, Ct);
        snapshot.LastSeenAt.Should().Be(seenAt);

        using var list = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        var item = (await DevicesApp.JsonAsync(list)).EnumerateArray().Single();
        item.GetProperty("revoked").GetBoolean().Should().BeTrue();
        item.GetProperty("canMaintain").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task List_ForAnOldAgent_OffersNeitherLogsNorMaintenance()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("0.1.0", "transport.keepalive.v1", "tv.remote");
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.AgentVersion is not null, "hello");

        using var response = await app.App.SendAsync(HttpMethod.Get, "/api/v1/devices/agents", bearer: app.Login.AccessToken);
        var item = (await DevicesApp.JsonAsync(response)).EnumerateArray().Single();

        item.GetProperty("agentVersion").GetString().Should().Be("0.1.0");
        item.GetProperty("agentBuild").ValueKind.Should().Be(JsonValueKind.Null);
        item.GetProperty("tvHost").ValueKind.Should().Be(JsonValueKind.Null);
        item.GetProperty("canReadLogs").GetBoolean().Should().BeFalse();
        item.GetProperty("canMaintain").GetBoolean().Should().BeFalse();
    }

    // ---- estado da atualização ----

    [Theory]
    [InlineData("up_to_date", Installed, "current")]
    [InlineData("up_to_date", Newer, "pending")]
    [InlineData("not_checked", null, "unchecked")]
    [InlineData("updating", Newer, "updating")]
    [InlineData("blocked", Newer, "blocked")]
    [InlineData("rolled_back", Newer, "rolled_back")]
    public async Task List_TellsTheUpdateStateTheHelloCarried(string outcome, string? latest, string expectedState)
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState(outcome, latest), "transport.keepalive.v1", Maintenance);

        var update = (await ListedAsync(app)).GetProperty("update");

        update.GetProperty("state").GetString().Should().Be(expectedState);
        update.GetProperty("installedSha").GetString().Should().Be(Installed);
        update.GetProperty("installedAt").GetDateTimeOffset().Should().Be(new DateTimeOffset(2026, 10, 20, 9, 15, 0, TimeSpan.Zero));
        update.GetProperty("checkedAt").ValueKind.Should().Be(JsonValueKind.String);
        update.GetProperty("nextCheckAt").ValueKind.Should().Be(JsonValueKind.String);
    }

    [Fact]
    public async Task List_FollowsTheUpdateMessagesTheAgentSendsWhileConnected()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState("up_to_date", Installed), "transport.keepalive.v1", Maintenance);

        await agent.SendTextAsync(agent.Envelope("agent.update.status.v1", UpdateState("updating", Newer)));
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Update?.Outcome == "updating", "estado novo");
        (await ListedAsync(app)).GetProperty("update").GetProperty("state").GetString().Should().Be("updating");

        await agent.SendTextAsync(agent.Envelope(
            "agent.update.status.v1", UpdateState("failed", Newer, reason: "não consegui baixar o pacote (ConnectError)")));
        await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Update?.Outcome == "failed", "falha");
        var failed = (await ListedAsync(app)).GetProperty("update");
        failed.GetProperty("state").GetString().Should().Be("failed");
        failed.GetProperty("reason").GetString().Should().Be("não consegui baixar o pacote (ConnectError)");
        failed.GetProperty("latestSha").GetString().Should().Be(Newer);
    }

    [Fact]
    public async Task List_AnAgentThatNeverToldItsUpdateStateHasNone_SoTheScreenSaysUnknownVersion()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectAsync(app, "transport.keepalive.v1", Logs, Maintenance);

        var item = await ListedAsync(app);

        item.GetProperty("update").ValueKind.Should().Be(JsonValueKind.Null);
        item.GetProperty("canRollback").GetBoolean().Should().BeFalse();
    }

    [Fact]
    public async Task UpdateMessage_OutsideTheContract_IsRefusedAndChangesNothing()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState("up_to_date", Installed), "transport.keepalive.v1", Maintenance);

        await agent.SendTextAsync(agent.Envelope("agent.update.status.v1", new JsonObject { ["outcome"] = "exploded" }));
        await agent.SendTextAsync(agent.Envelope(
            "agent.update.status.v1", new JsonObject { ["outcome"] = "failed", ["reason"] = new string('x', 201) }));
        await TransportApp.WaitUntilAsync(
            () => app.App.Logs.Lines.Count(l => l.Contains("agent.update.status.v1", StringComparison.Ordinal)) >= 2, "recusas registradas");

        app.Presence.Get(app.Agent.Slug)!.Update!.Outcome.Should().Be("up_to_date");
    }

    [Fact]
    public async Task UpdateState_NeverLeavesInPresenceEvents()
    {
        await using var app = await TransportApp.StartAsync(_postgres);
        await using var agent = await ConnectWithUpdateAsync(app, UpdateState("failed", Newer, Previous, "segredo-de-teste"), Maintenance);

        JsonSerializer.Serialize(app.Presence.All()).Should().NotContain(Installed).And.NotContain("segredo-de-teste");
    }
}
