using System.Collections;
using System.Reflection;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;
using UniOver.Modules.Tv.Tests.Commands;
using UniOver.Modules.Tv.Tests.Support;

namespace UniOver.Modules.Tv.Tests.Adapters;

public class TvLinkWatcherTests
{
    private const string _agent = "pc-casa";
    private static readonly Guid _tvId = Guid.NewGuid();

    private sealed class Presence : ITvAgentPresence
    {
        public bool Fresh { get; set; } = true;

        public Func<string, bool>? FailOnCheck { get; set; }

        public Action<string>? OnIsOnline { get; set; }

        public string? StaleAgent { get; set; }

        public string CheckFailureMessage { get; set; } = "Erro de presença";

        public bool IsOnline(string agentId)
        {
            OnIsOnline?.Invoke(agentId);
            return FailOnCheck?.Invoke(agentId) == true
                ? throw new InvalidOperationException(CheckFailureMessage)
                : true;
        }

        public DateTimeOffset? OfflineSince(string agentId) => null;

        public bool IsOfflineBeyondReconnectGrace(string agentId) => false;

        public bool HasRecentReport(string agentId, TimeSpan within) => Fresh && agentId != StaleAgent;
    }

    private sealed class Stream : ITvStreamPublisher
    {
        public List<(Guid TvId, TvState State)> Published { get; } = [];

        public Action? OnPublish { get; set; }

        public Task? Pending { get; set; }

        public Func<Guid, bool>? FailOnPublish { get; set; }

        public string PublishFailureMessage { get; set; } = "Erro ao publicar";

        public void PublishState(TvState state) => Published.Add((Guid.Empty, state));

        public void PublishState(Guid tvId, TvState state)
        {
            if (FailOnPublish?.Invoke(tvId) == true)
            {
                throw new InvalidOperationException(PublishFailureMessage);
            }

            lock (Published)
            {
                Published.Add((tvId, state));
            }

            OnPublish?.Invoke();
        }

        public void PublishShortcuts(IReadOnlyList<TvShortcut> shortcuts)
        {
        }

        public void PublishWatchdog(TvWatchdogEntry entry)
        {
        }
    }

    private static (TvLinkWatcher Watcher, Presence Presence, Stream Stream) Rig(
        ILogger<TvLinkWatcher>? logger = null)
    {
        var store = new InMemoryTvStateStore();
        store.Apply(_agent, new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow));
        var presence = new Presence();
        var stream = new Stream();
        var watcher = new TvLinkWatcher(store, presence, stream, Options.Create(new TvModuleOptions()), logger ?? NullLogger<TvLinkWatcher>.Instance);
        watcher.Track(_tvId, _agent, TvState.From(store.Last(_agent), agentOnline: true));
        return (watcher, presence, stream);
    }

    private static TvState ReadyView() =>
        TvState.From(new TvStateSnapshot(TvStateText.PowerOn, 10, null, TvStateText.ConnectionHot, DateTimeOffset.UtcNow), agentOnline: true);

    private static IDictionary WatchedEntries(TvLinkWatcher watcher) => IndexDictionary(watcher, "_byAgent");

    private static Dictionary<Guid, string> WatchedAgentEntries(TvLinkWatcher watcher)
    {
        // A única fonte de verdade é o dicionário por agente; a visão TV para agente se deriva dele.
        var agentByTv = new Dictionary<Guid, string>();
        foreach (DictionaryEntry entry in WatchedEntries(watcher))
        {
            var watched = (TvWatchIndex.Entry)entry.Value!;
            agentByTv[watched.TvId] = (string)entry.Key!;
        }

        return agentByTv;
    }

    private static IDictionary IndexDictionary(TvLinkWatcher watcher, string field)
    {
        var index = typeof(TvLinkWatcher).GetField("_watch", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(watcher)!;
        return (IDictionary)index.GetType().GetField(field, BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(index)!;
    }

    private static object TrackedEntry(TvLinkWatcher watcher, string agentSlug = _agent) =>
        WatchedEntries(watcher)[agentSlug]!;

    private sealed class CountingStream : ITvStreamPublisher
    {
        public int PublishedCount { get; private set; }

        public void PublishState(TvState state) => PublishedCount++;

        public void PublishState(Guid tvId, TvState state) => PublishedCount++;

        public void PublishShortcuts(IReadOnlyList<TvShortcut> shortcuts)
        {
        }

        public void PublishWatchdog(TvWatchdogEntry entry)
        {
        }
    }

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
    public void AnUnchangedReport_KeepsTheTrackedEntry()
    {
        var (watcher, _, _) = Rig();
        var before = TrackedEntry(watcher);

        watcher.Publish(_tvId, _agent, ReadyView());

        TrackedEntry(watcher).Should().BeSameAs(before, "relatório com elo inalterado não pode refazer o item vigiado");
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
    public void RepeatedReportsWithoutBindingChange_DoNotSweepTheWatchedCollection()
    {
        const int tvCount = 256;
        const int iterations = 64;
        var ready = ReadyView();
        var unresponsive = TvState.From(null, agentOnline: true);

        static (TvLinkWatcher Watcher, Guid TargetTv, string TargetAgent, Dictionary<string, object> OtherSnapshots) BuildWatcher(int count, TvState initial)
        {
            var watcher = new TvLinkWatcher(
                new InMemoryTvStateStore(),
                new Presence(),
                new CountingStream(),
                Options.Create(new TvModuleOptions()),
                NullLogger<TvLinkWatcher>.Instance);

            Guid targetTv = Guid.Empty;
            const string targetAgent = "pc-0";
            for (var i = 0; i < count; i++)
            {
                var tv = Guid.NewGuid();
                var slug = $"pc-{i}";
                if (i == 0)
                {
                    targetTv = tv;
                }

                watcher.Track(tv, slug, initial);
            }

            var watched = WatchedEntries(watcher);
            var snapshots = new Dictionary<string, object>(StringComparer.Ordinal);
            foreach (DictionaryEntry entry in watched)
            {
                var key = (string)entry.Key;
                if (!string.Equals(key, targetAgent, StringComparison.Ordinal))
                {
                    snapshots[key] = entry.Value!;
                }
            }

            return (watcher, targetTv, targetAgent, snapshots);
        }

        var (singleWatcher, singleTv, singleAgent, _) = BuildWatcher(1, ready);
        var (manyWatcher, manyTv, manyAgent, otherSnapshots) = BuildWatcher(tvCount, ready);

        // Aquecimento fora da medição para estabilizar compilação JIT.
        for (var i = 0; i < 64; i++)
        {
            singleWatcher.Publish(singleTv, singleAgent, ready);
            manyWatcher.Publish(manyTv, manyAgent, ready);
        }

        var entryBefore = TrackedEntry(manyWatcher, manyAgent);
        var unchangedBefore = GC.GetAllocatedBytesForCurrentThread();
        for (var i = 0; i < iterations; i++)
        {
            manyWatcher.Publish(manyTv, manyAgent, ready);
        }

        var unchangedAllocated = GC.GetAllocatedBytesForCurrentThread() - unchangedBefore;
        unchangedAllocated.Should().Be(0, "relatórios inalterados não podem materializar varredura nem realocar entradas");
        TrackedEntry(manyWatcher, manyAgent).Should().BeSameAs(entryBefore);

        // Aquece também o caminho em que o elo muda sem mudar o vínculo.
        singleWatcher.Publish(singleTv, singleAgent, unresponsive);
        singleWatcher.Publish(singleTv, singleAgent, ready);
        manyWatcher.Publish(manyTv, manyAgent, unresponsive);
        manyWatcher.Publish(manyTv, manyAgent, ready);

        var singleChangedBefore = GC.GetAllocatedBytesForCurrentThread();
        for (var i = 0; i < iterations; i++)
        {
            singleWatcher.Publish(singleTv, singleAgent, (i & 1) == 0 ? unresponsive : ready);
        }

        var singleChangedAllocated = GC.GetAllocatedBytesForCurrentThread() - singleChangedBefore;

        var manyChangedBefore = GC.GetAllocatedBytesForCurrentThread();
        for (var i = 0; i < iterations; i++)
        {
            manyWatcher.Publish(manyTv, manyAgent, (i & 1) == 0 ? unresponsive : ready);
        }

        var manyChangedAllocated = GC.GetAllocatedBytesForCurrentThread() - manyChangedBefore;
        manyChangedAllocated.Should().Be(singleChangedAllocated, "atualizar o elo da mesma TV deve custar O(1), sem varrer as demais entradas");

        var watchedAfter = WatchedEntries(manyWatcher);
        watchedAfter.Count.Should().Be(tvCount);
        foreach (var (slug, snapshot) in otherSnapshots)
        {
            watchedAfter[slug].Should().BeSameAs(snapshot, "as entradas das outras TVs permanecem intocadas");
        }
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

    private sealed class Selection(UniOver.Modules.Tv.Features.Selection.TvTarget target)
        : UniOver.Modules.Tv.Features.Selection.ITvCurrentSelection
    {
        public UniOver.Modules.Tv.Features.Selection.TvTarget Current => target;

        public bool TryGet(out UniOver.Modules.Tv.Features.Selection.TvTarget? found)
        {
            found = target;
            return true;
        }

        public void Set(UniOver.Modules.Tv.Features.Selection.TvTarget value)
        {
        }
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
