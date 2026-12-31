using AwesomeAssertions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;
using UniOver.Modules.Tv.Tests.Support;

namespace UniOver.Modules.Tv.Tests.Adapters;

public partial class TvLinkWatcherTests
{
    [Fact]
    public void WhenOneAgentThrowsDuringCheck_SubsequentAgentsAreStillProcessed_AndFailureIsLogged()
    {
        var store = new InMemoryTvStateStore();
        var tv1 = Guid.NewGuid();
        var tv2 = Guid.NewGuid();
        const string agent1 = "pc-falho";
        const string agent2 = "pc-bom";

        store.Apply(agent1, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        store.Apply(agent2, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));

        var presence = new Presence
        {
            FailOnCheck = id => id == agent1,
            CheckFailureMessage = "Host=ep-segredo.neon.tech;Username=uniover_owner;Password=senha-do-banco",
        };
        var stream = new Stream();
        var logger = new CapturingLogger<TvLinkWatcher>();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), logger);

        watcher.Track(tv1, agent1, TvState.From(store.Last(agent1), agentOnline: true));
        watcher.Track(tv2, agent2, TvState.From(store.Last(agent2), agentOnline: true));

        // pc-bom fica stale, logo seu elo deve mudar para pc_offline
        presence.Fresh = false;

        watcher.Check();

        // 1. O agente subsequente (pc-bom) foi devidamente processado e publicado
        var (publishedTvId, publishedState) = stream.Published.Should().ContainSingle().Subject;
        publishedTvId.Should().Be(tv2);
        publishedState.Link!.State.Should().Be(TvLinkText.PcOffline);

        // 2. A falha no pc-falho foi devidamente registrada no log com identificador e tipo de erro
        var line = logger.Lines.Should().ContainSingle().Subject;
        line.Level.Should().Be(LogLevel.Error);
        line.Exception.Should().BeNull("a regra de arquitetura proíbe passar a exceção inteira ao log");
        line.Message.Should().Contain(agent1);
        line.Message.Should().Contain(tv1.ToString());
        line.Message.Should().Contain(nameof(InvalidOperationException));
        logger.Everything.Should().NotContain("ep-segredo").And.NotContain("senha-do-banco");
    }

    [Fact]
    public void WhenStreamPublishThrowsForAnAgent_SubsequentAgentsAreStillProcessed_AndFailureIsLogged()
    {
        var store = new InMemoryTvStateStore();
        var tv1 = Guid.NewGuid();
        var tv2 = Guid.NewGuid();
        const string agent1 = "pc-com-stream-quebrado";
        const string agent2 = "pc-com-stream-ok";

        store.Apply(agent1, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        store.Apply(agent2, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));

        var presence = new Presence { Fresh = false };
        var stream = new Stream
        {
            FailOnPublish = id => id == tv1,
            PublishFailureMessage = "Host=ep-privado.neon.tech;Secret=token-invalido",
        };
        var logger = new CapturingLogger<TvLinkWatcher>();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), logger);

        watcher.Track(tv1, agent1, TvState.From(store.Last(agent1), agentOnline: true));
        watcher.Track(tv2, agent2, TvState.From(store.Last(agent2), agentOnline: true));

        watcher.Check();

        // O segundo agente foi publicado com sucesso apesar do erro no primeiro
        var (publishedTvId, publishedState) = stream.Published.Should().ContainSingle().Subject;
        publishedTvId.Should().Be(tv2);
        publishedState.Link!.State.Should().Be(TvLinkText.PcOffline);

        // O erro do primeiro foi logado
        var line = logger.Lines.Should().ContainSingle().Subject;
        line.Level.Should().Be(LogLevel.Error);
        line.Exception.Should().BeNull();
        line.Message.Should().Contain(agent1);
        line.Message.Should().Contain(tv1.ToString());
        line.Message.Should().Contain(nameof(InvalidOperationException));
        logger.Everything.Should().NotContain("ep-privado").And.NotContain("token-invalido");
    }

    [Fact]
    public void WhenPassFails_LogsPassFailureWithoutExceptionObject()
    {
        var logger = new CapturingLogger<TvLinkWatcher>();
        var watcher = new TvLinkWatcher(
            new InMemoryTvStateStore(), new Presence(), new Stream(), Options.Create(new TvModuleOptions()), logger);

        watcher.LogPassFailed(nameof(InvalidOperationException));

        var line = logger.Lines.Should().ContainSingle().Subject;
        line.Level.Should().Be(LogLevel.Error);
        line.Exception.Should().BeNull();
        line.Message.Should().Contain(nameof(InvalidOperationException));
    }
}
