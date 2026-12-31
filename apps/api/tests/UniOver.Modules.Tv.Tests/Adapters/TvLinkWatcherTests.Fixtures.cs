using System.Collections;
using System.Reflection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Tests.Adapters;

public partial class TvLinkWatcherTests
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
}
