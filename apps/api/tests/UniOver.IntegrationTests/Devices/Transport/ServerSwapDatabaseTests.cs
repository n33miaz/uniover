using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Features.Presence;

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
