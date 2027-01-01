using System.Text;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Ports;

namespace UniOver.IntegrationTests.Devices.Transport;

/// <summary>
/// Na troca de instância as duas só se falam pelo banco: a hora de abertura da conexão mais nova do agente, que a nova grava, é o
/// que impede a antiga de dar por caído um agente que já mudou.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class ServerSwapDatabaseTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task TheEndOfAnOldLink_KeepsTheAgentOnline_OnlyWhenAnotherServerRecordedANewerConnection(bool moved)
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PresenceGraceSeconds = 150 });
        var openedAt = app.App.Time.GetUtcNow();
        await using var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("1.2.3", ["tv.remote"]);
        await TransportApp.WaitUntilAsync(async () => await ConnectedAtAsync(app) == openedAt, "abertura gravada");
        var newer = app.App.Services.GetRequiredService<INewerConnections>();
        (await newer.HasNewerThanAsync(app.Agent.Slug, openedAt, Ct)).Should().BeFalse("a própria conexão não é mais nova que ela");

        app.App.Time.Advance(TimeSpan.FromMinutes(5));
        if (moved)
        {
            // O que a instância nova grava ao receber o agente.
            await app.App.Services.GetRequiredService<AgentPresencePersistence>()
                .RecordConnectedAsync(app.Agent.Slug, app.App.Time.GetUtcNow(), Ct);
        }

        await agent.DisposeAsync();
        await TransportApp.WaitUntilAsync(async () => await LastSeenAsync(app) == app.App.Time.GetUtcNow(), "saída gravada");
        (await newer.HasNewerThanAsync(app.Agent.Slug, openedAt, Ct)).Should().Be(moved, "a saída também renova o último sinal, mas não conta");
        app.App.Time.Advance(TimeSpan.FromSeconds(151));

        if (!moved)
        {
            await TransportApp.WaitUntilAsync(() => app.Presence.Get(app.Agent.Slug)?.Connected == false, "queda anunciada");
            return;
        }

        await Task.Delay(TimeSpan.FromSeconds(1), Ct);
        app.Presence.Get(app.Agent.Slug)!.Connected.Should().BeTrue();
    }

    [Fact]
    public async Task ACandidateWhoseConfirmationCannotBeSent_DoesNotRecordANewerConnection()
    {
        await using var app = await TransportApp.StartAsync(postgres, new DevicesAppOptions { PresenceGraceSeconds = 150 });
        var openedAt = app.App.Time.GetUtcNow();
        await using var agent = await app.ConnectAsync();
        await agent.SendHelloAsync("1.2.3", ["tv.remote"]);
        await TransportApp.WaitUntilAsync(async () => await ConnectedAtAsync(app) == openedAt, "connection recorded");
        app.App.Time.Advance(TimeSpan.FromMinutes(5));

        var hello = agent.Envelope("agent.hello.v1", new JsonObject
        {
            ["agentVersion"] = "1.2.3",
            ["capabilities"] = new JsonArray(),
            ["handover"] = true,
            ["instanceId"] = Guid.CreateVersion7().ToString(),
        });
        await app.App.Services.GetRequiredService<AgentHub>().RunSessionAsync(new UnreachableCandidate(app.Agent.Slug, hello), Ct);

        (await ConnectedAtAsync(app)).Should().Be(openedAt, "a newer time tells the other server to close the link that works");
        app.Presence.Get(app.Agent.Slug)!.Connected.Should().BeTrue();
    }

    /// <summary>A candidate that presents itself and is gone before the confirmation.</summary>
    private sealed class UnreachableCandidate(string slug, string hello) : IAgentSession
    {
        private byte[]? _hello = Encoding.UTF8.GetBytes(hello);

        public string AgentId => slug;

        public bool IsHandoverCandidate => true;

        public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) =>
            ValueTask.FromResult(Interlocked.Exchange(ref _hello, null));

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) => ValueTask.FromResult(false);

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken) => Task.CompletedTask;

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private static async Task<DateTimeOffset?> ConnectedAtAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.AgentPresenceSnapshots.Where(x => x.AgentId == app.Agent.Id).Select(x => x.ConnectedAt).SingleOrDefaultAsync(Ct);
    }

    private static async Task<DateTimeOffset?> LastSeenAsync(TransportApp app)
    {
        await using var db = app.App.Db();
        return await db.AgentPresenceSnapshots.Where(x => x.AgentId == app.Agent.Id).Select(x => x.LastSeenAt).SingleOrDefaultAsync(Ct);
    }
}
