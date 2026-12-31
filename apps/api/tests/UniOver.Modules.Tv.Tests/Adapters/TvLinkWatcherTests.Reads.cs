using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Tests.Adapters;

public partial class TvLinkWatcherTests
{
    [Fact]
    public void ALinkChangeSeenByARead_IsStillPublishedByTheNextPass()
    {
        var (watcher, presence, stream) = Rig();
        presence.Fresh = false;
        var read = TvState.From(new InMemoryTvStateStore().Last(_agent), agentOnline: true, reportFresh: false);

        watcher.Track(_tvId, _agent, read);
        watcher.Check();

        var (tvId, state) = stream.Published.Should().ContainSingle().Subject;
        tvId.Should().Be(_tvId);
        state.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Fact]
    public void ALinkChangePublishedByARead_BecomesTheBaseline_SoTheNextPassDoesNotRepeatIt()
    {
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        var presence = new Presence();
        var stream = new Stream();
        var options = Options.Create(new TvModuleOptions());
        var watcher = new TvLinkWatcher(store, presence, stream, options, NullLogger<TvLinkWatcher>.Instance);
        watcher.Track(_tvId, _agent, TvState.From(store.Last(_agent), agentOnline: true));
        var target = new UniOver.Modules.Tv.Features.Selection.TvTarget(_tvId, _agent, "TV", true);
        var provider = new TvStateProvider(new Selection(target), store, presence, options, watcher);

        presence.Fresh = false;
        provider.Current(target);
        watcher.Check();

        stream.Published.Should().ContainSingle("a leitura já publicou o elo e a passada não repete");
    }

    [Fact]
    public void AnObservedReadThatChangesNothing_StartsWatchingTheAgentWithoutPublishing()
    {
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        store.NoteOnline(_agent, true);
        var presence = new Presence();
        var stream = new Stream();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);

        watcher.ObserveRead(_tvId, _agent, ReadyView(), online: true);

        stream.Published.Should().BeEmpty("a leitura sem mudança não publica");
        WatchedEntries(watcher).Contains(_agent).Should().BeTrue("a leitura passa a vigiar o agente");

        // O elo anotado pela leitura é a linha de base: a passada seguinte não repete nada.
        watcher.Check();
        stream.Published.Should().BeEmpty();
        WatchedEntries(watcher).Contains(_agent).Should().BeTrue();
    }

    [Fact]
    public void AnObservedReadThatSeesTheAgentComeBack_PublishesOnce_AndTheNextPassWithTheSameStateDoesNotRepeat()
    {
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        var presence = new Presence { Fresh = false };
        var stream = new Stream();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);

        // O agente volta a falar: o relato de presença muda e publica o elo da leitura exatamente uma vez.
        watcher.ObserveRead(_tvId, _agent, ReadyView(), online: true);

        var (publishedTvId, publishedState) = stream.Published.Should().ContainSingle().Subject;
        publishedTvId.Should().Be(_tvId);
        publishedState.Link!.State.Should().Be(TvLinkText.Ready);
        WatchedEntries(watcher).Contains(_agent).Should().BeTrue("a leitura começa a vigiar o agente");

        // A passada seguinte enxerga o agente realmente fora da janela de relato: o elo mudou de verdade em relação ao
        // anotado pela leitura, então publica de novo.
        watcher.Check();
        stream.Published.Select(p => p.State.Link!.State).Should().Equal(TvLinkText.Ready, TvLinkText.PcOffline);

        // O agente volta a ficar recente: publica de novo.
        presence.Fresh = true;
        watcher.Check();

        stream.Published.Select(p => p.State.Link!.State).Should().Equal(TvLinkText.Ready, TvLinkText.PcOffline, TvLinkText.Ready);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AReadPausedAcrossRelinking_KeepsTheNewAgentWatched(bool oldPresenceAlreadyKnown)
    {
        const string newAgent = "pc-novo";
        var store = new InMemoryTvStateStore();
        var presence = new Presence();
        var stream = new Stream();
        var options = Options.Create(new TvModuleOptions());
        var watcher = new TvLinkWatcher(store, presence, stream, options, NullLogger<TvLinkWatcher>.Instance);
        var target = new UniOver.Modules.Tv.Features.Selection.TvTarget(_tvId, _agent, "TV", true);
        var provider = new TvStateProvider(new Selection(target), store, presence, options, watcher);
        var handler = new UniOver.Modules.Tv.Features.Config.BindAgentHandler(
            null!, null!, null!, null!, store, presence, stream, null!, null!, null!, TimeProvider.System, watcher: watcher, options: options);
        watcher.Track(_tvId, _agent, TvState.From(null, agentOnline: true));
        if (oldPresenceAlreadyKnown)
        {
            store.NoteOnline(_agent, true);
        }

        var readStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var resumeRead = new ManualResetEventSlim();
        var timeout = TimeSpan.FromSeconds(10);
        var cancellationToken = TestContext.Current.CancellationToken;
        presence.OnIsOnline = agentId =>
        {
            if (agentId == _agent)
            {
                readStarted.SetResult();
                if (!resumeRead.Wait(timeout, cancellationToken))
                {
                    throw new TimeoutException("A leitura antiga não foi liberada.");
                }
            }
        };

        var oldRead = Task.Run(() => provider.Current(target), cancellationToken);
        try
        {
            await readStarted.Task.WaitAsync(timeout, cancellationToken);
            handler.AnnounceNewAgent(_tvId, newAgent);
        }
        finally
        {
            resumeRead.Set();
            await oldRead.WaitAsync(timeout, cancellationToken);
        }

        presence.OnIsOnline = null;
        presence.StaleAgent = newAgent;
        watcher.Check();

        stream.Published.Select(update => (update.TvId, update.State.Link!.State))
            .Should().Equal((_tvId, TvLinkText.TvUnresponsive), (_tvId, TvLinkText.PcOffline));
    }
}
