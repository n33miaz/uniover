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
    public void ASilentAgent_PastTheStaleWindow_PublishesPcOfflineToThatTv_WithoutAnyRead()
    {
        var (watcher, presence, stream) = Rig();

        watcher.Check();
        stream.Published.Should().BeEmpty("nada mudou");

        presence.Fresh = false;
        watcher.Check();

        var (tvId, state) = stream.Published.Should().ContainSingle().Subject;
        tvId.Should().Be(_tvId);
        state.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Fact]
    public void WhenTheAgentSpeaksAgain_WithoutTvState_TheRestoredLinkIsPublished()
    {
        var (watcher, presence, stream) = Rig();
        presence.Fresh = false;
        watcher.Check();

        presence.Fresh = true;
        watcher.Check();

        stream.Published.Select(p => p.State.Link!.State).Should().Equal(TvLinkText.PcOffline, TvLinkText.Ready);
    }

    [Fact]
    public void AnUnchangedLink_IsNotPublishedAgain()
    {
        var (watcher, presence, stream) = Rig();
        presence.Fresh = false;

        watcher.Check();
        watcher.Check();
        watcher.Check();

        stream.Published.Should().ContainSingle();
    }

    [Fact]
    public async Task ACheckRacingAReport_NeverPublishesItsOlderViewAfterTheReport()
    {
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        var presence = new Presence();
        TvLinkWatcher? watcher = null;
        var stream = new Stream();
        var ready = TvState.From(store.Last(_agent), agentOnline: true);
        stream.OnPublish = () =>
        {
            // Um relato chega justo enquanto a passada publica: precisa esperar a passada, e vencer depois.
            stream.Pending = Task.Run(() => watcher!.Publish(_tvId, _agent, ready));
            Thread.Sleep(100);
            stream.OnPublish = null;
        };
        watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);
        watcher.Track(_tvId, _agent, ready);

        presence.Fresh = false;
        watcher.Check();
        await stream.Pending!;
        presence.Fresh = true;
        watcher.Check();

        stream.Published.Select(p => p.State.Link!.State).Should().Equal(TvLinkText.PcOffline, TvLinkText.Ready);
    }
}
