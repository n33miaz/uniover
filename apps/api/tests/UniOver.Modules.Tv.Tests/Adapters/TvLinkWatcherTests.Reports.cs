using System.Collections;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Tests.Adapters;

public partial class TvLinkWatcherTests
{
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
    public void AnUnchangedReport_KeepsTheTrackedEntry()
    {
        var (watcher, _, _) = Rig();
        var before = TrackedEntry(watcher);

        watcher.Publish(_tvId, _agent, ReadyView());

        TrackedEntry(watcher).Should().BeSameAs(before, "relatório com elo inalterado não pode refazer o item vigiado");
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
}
