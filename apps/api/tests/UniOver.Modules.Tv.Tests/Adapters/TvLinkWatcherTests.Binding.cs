using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;
using UniOver.Modules.Tv.Tests.Commands;

namespace UniOver.Modules.Tv.Tests.Adapters;

public partial class TvLinkWatcherTests
{
    [Fact]
    public void AnAgentNeverTracked_IsNotWatched()
    {
        var stream = new Stream();
        var watcher = new TvLinkWatcher(
            new InMemoryTvStateStore(), new Presence { Fresh = false }, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);

        watcher.Check();

        stream.Published.Should().BeEmpty();
    }

    [Fact]
    public void WhenTheTvMovesToAnotherAgent_TheOldAgentIsNoLongerPublishedToIt()
    {
        var (watcher, presence, stream) = Rig();

        watcher.Rebind(_tvId, "pc-novo");
        presence.Fresh = false;
        watcher.Check();

        stream.Published.Should().BeEmpty();
    }

    [Fact]
    public void WhenAnotherAgentReportsForTheTv_TheOldOneStopsBeingWatched()
    {
        var (watcher, presence, stream) = Rig();
        watcher.Track(_tvId, "pc-novo", TvState.From(null, agentOnline: true));

        presence.Fresh = false;
        watcher.Check();

        stream.Published.Should().OnlyContain(p => p.State.Link!.State == TvLinkText.PcOffline);
        stream.Published.Should().ContainSingle("só o agente atual da TV é vigiado");
    }

    [Fact]
    public void WhenAnotherAgentReportsForTheTv_TheOldAgentGoingStaleAlone_PublishesNothing()
    {
        var (watcher, presence, stream) = Rig();

        watcher.Track(_tvId, "pc-novo", TvState.From(null, agentOnline: true));
        presence.StaleAgent = _agent;

        watcher.Check();

        stream.Published.Should().BeEmpty("a troca de agente precisa tirar o antigo da vigia");
    }

    [Fact]
    public void RebindingTheTvToItsCurrentAgent_KeepsItWatched()
    {
        var (watcher, presence, stream) = Rig();

        watcher.Rebind(_tvId, _agent);
        presence.Fresh = false;

        watcher.Check();

        var (tvId, state) = stream.Published.Should().ContainSingle().Subject;
        tvId.Should().Be(_tvId);
        state.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Fact]
    public void WhenAnotherTvTakesOverTheSameAgent_TheFirstTvReclaimsItWithAnUnchangedReport()
    {
        var (watcher, presence, stream) = Rig();
        var otherTv = Guid.NewGuid();

        watcher.Rebind(otherTv, _agent);
        watcher.Publish(otherTv, _agent, ReadyView());
        watcher.Publish(_tvId, _agent, ReadyView());

        presence.Fresh = false;
        watcher.Check();

        var (tvId, state) = stream.Published.Should().ContainSingle(p => p.State.Link!.State == TvLinkText.PcOffline).Subject;
        tvId.Should().Be(_tvId, "o relato inalterado da TV anterior precisa reassumir a vigia do agente");
        state.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Fact]
    public void WhenAnotherTvRebindsToTheWatchedAgent_ThePreviousTvStopsBeingWatchedBeforeAnyReport()
    {
        var (watcher, presence, stream) = Rig();
        var otherTv = Guid.NewGuid();

        watcher.Rebind(otherTv, _agent);
        presence.Fresh = false;
        watcher.Check();

        WatchedEntries(watcher).Contains(_agent).Should().BeFalse("o vínculo antigo foi desfeito ao transferir o agente");
        WatchedAgentEntries(watcher).ContainsKey(_tvId).Should().BeFalse();
        stream.Published.Should().BeEmpty("a TV anterior não pode mais receber mudanças do agente transferido");
    }

    [Fact]
    public void WhenTheTvIsRemoved_TheOldAgentStopsBeingWatched_AndOtherWatchedTvsRemainIntact()
    {
        var (watcher, presence, stream) = Rig();
        var otherTv = Guid.NewGuid();
        const string otherAgent = "pc-outro";
        watcher.Track(otherTv, otherAgent, ReadyView());

        watcher.Remove(_tvId);
        watcher.Publish(_tvId, _agent, ReadyView());
        presence.Fresh = false;
        watcher.Check();

        WatchedEntries(watcher).Contains(_agent).Should().BeFalse("a remoção invalida o agente vigiado da TV removida");
        WatchedAgentEntries(watcher).ContainsKey(_tvId).Should().BeFalse();
        var (publishedTvId, state) = stream.Published.Should().ContainSingle().Subject;
        publishedTvId.Should().Be(otherTv);
        state.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Fact]
    public async Task WhenSynchronizeBindingFails_ThePreviousWatchedItemIsInvalidated()
    {
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        var presence = new Presence();
        var stream = new Stream();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);
        var saved = ConfiguredTv.Create("TV Sala", _agent, isDefault: false, Guid.NewGuid(), DateTimeOffset.UtcNow);
        watcher.Track(saved.Id, _agent, ReadyView());

        await using var unconfiguredDb = new TvDbContext(new DbContextOptions<TvDbContext>());
        await watcher.SynchronizeBindingAsync(unconfiguredDb, saved, new FixedAgentResolver(_agent), _ => { });

        WatchedEntries(watcher).Contains(_agent).Should().BeFalse("a perda de confirmação do vínculo invalida o item vigiado");
        WatchedAgentEntries(watcher).ContainsKey(saved.Id).Should().BeFalse();
        presence.Fresh = false;
        watcher.Check();
        stream.Published.Should().BeEmpty();
    }

    [Fact]
    public void RelinkingAnotherTv_KeepsTheCurrentTvWatched()
    {
        var (watcher, presence, stream) = Rig();

        watcher.Rebind(Guid.NewGuid(), "pc-novo");
        presence.Fresh = false;
        watcher.Check();

        stream.Published.Should().ContainSingle();
    }

    [Fact]
    public void AnAgentBoundWithTheWatcher_IsPublishedAndWatched()
    {
        var stream = new Stream();
        var presence = new Presence();
        var store = new InMemoryTvStateStore();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);
        var handler = new UniOver.Modules.Tv.Features.Config.BindAgentHandler(
            null!, null!, null!, null!, store, presence, stream, null!, null!, null!, TimeProvider.System, watcher: watcher);

        handler.AnnounceNewAgent(_tvId, _agent);
        stream.Published.Should().ContainSingle();

        presence.Fresh = false;
        watcher.Check();

        stream.Published.Should().HaveCount(2);
        stream.Published[1].State.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Fact]
    public void AnAgentBoundWithAStaleReport_IsAnnouncedAsPcOffline()
    {
        var stream = new Stream();
        var presence = new Presence { Fresh = false };
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), NullLogger<TvLinkWatcher>.Instance);
        var handler = new UniOver.Modules.Tv.Features.Config.BindAgentHandler(
            null!, null!, null!, null!, store, presence, stream, null!, null!, null!, TimeProvider.System, watcher: watcher,
            options: Options.Create(new TvModuleOptions()));

        handler.AnnounceNewAgent(_tvId, _agent);
        watcher.Check();

        stream.Published.Should().ContainSingle().Which.State.Link!.State.Should().Be(TvLinkText.PcOffline);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void WhenThePcGoesToAnotherTv_TheFormerOneIsNoLongerWatched_AndItsReportsAreRefused(bool announced)
    {
        var (watcher, presence, stream) = Rig();
        var parked = ConfiguredTv.Create("Sala", _agent, isDefault: false, Guid.NewGuid(), DateTimeOffset.UtcNow);
        watcher.Publish(parked.Id, _agent, ReadyView());
        parked.Park("samsung", Guid.NewGuid(), DateTimeOffset.UtcNow);
        stream.Published.Clear();

        if (announced)
        {
            watcher.Announce(parked);
            stream.Published.Should().ContainSingle().Which.State.AgentLinked.Should().BeFalse("its screens learn that it has no PC now");
            stream.Published.Clear();
        }
        else
        {
            watcher.Rebind(parked.Id, parked.AgentSlug);
        }

        watcher.Publish(parked.Id, _agent, ReadyView());
        presence.Fresh = false;
        watcher.Check();
        stream.Published.Should().BeEmpty();
    }
}
