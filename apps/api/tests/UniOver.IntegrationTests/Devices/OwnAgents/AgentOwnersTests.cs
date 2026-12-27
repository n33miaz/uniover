using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.IntegrationTests.Tv;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;

namespace UniOver.IntegrationTests.Devices.OwnAgents;

/// <summary>Whose each PC is, asked for several accounts at once.</summary>
[Collection(PostgresGroup.Name)]
public sealed class AgentOwnersTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task TheSlugsOfSeveralAccounts_ComeInOneCommand_EachUnderWhoPairedIt()
    {
        var counter = new CommandCounter();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { ConfigureServices = counter.Watch });
        var (ana, bia, caio, davi) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        var now = app.Time.GetUtcNow();
        await using (var db = DevicesApp.CreateContext(app.Database.OwnerConnection))
        {
            var removed = Agent.Create(Guid.CreateVersion7(), "pc-ana-2", "PC", "windows", ana, now);
            removed.Revoke(now, ana, "test");
            db.Agents.AddRange(
                Agent.Create(Guid.CreateVersion7(), "pc-ana-1", "PC", "windows", ana, now), removed,
                Agent.Create(Guid.CreateVersion7(), "pc-bia", "PC", "windows", bia, now),
                Agent.Create(Guid.CreateVersion7(), "pc-davi", "PC", "windows", davi, now));
            await db.SaveChangesAsync(Ct);
        }

        await using var scope = app.Services.CreateAsyncScope();
        var agents = scope.ServiceProvider.GetRequiredService<IAgentDirectory>();
        IReadOnlyDictionary<Guid, IReadOnlyList<string>> found = new Dictionary<Guid, IReadOnlyList<string>>();
        var commands = await counter.DuringAsync(async () => found = await agents.ListSlugsPairedByAsync([ana, bia, caio], Ct));

        commands.Should().ContainSingle();
        found.Keys.Should().BeEquivalentTo([ana, bia]);
        found[ana].Should().BeEquivalentTo("pc-ana-1", "pc-ana-2");
        found[bia].Should().Equal("pc-bia");
        (await agents.ListSlugsPairedByAsync([], Ct)).Should().BeEmpty();
    }
}
