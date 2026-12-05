using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using AwesomeAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Cleanup;
using UniOver.Modules.Tv.Ports;
using UniOver.Modules.Tv.Tests.Support;

namespace UniOver.Modules.Tv.Tests.Adapters;

public class TvPresenceListenerTests
{
    private sealed class Resolver(TvAgentBinding? last, TaskCompletionSource<TvAgentBinding>? slowRead = null) : ITvAgentResolver
    {
        public int Reads { get; private set; }

        public ValueTask<TvAgentBinding> ResolveAsync(CancellationToken cancellationToken)
        {
            Reads++;
            return slowRead is null ? ValueTask.FromResult(last!) : new ValueTask<TvAgentBinding>(slowRead.Task);
        }

        public bool TryGetLast([NotNullWhen(true)] out TvAgentBinding? binding)
        {
            binding = last;
            return binding is not null;
        }

        public void Set(TvAgentBinding binding)
        {
        }

        public void Invalidate()
        {
        }
    }

    private sealed class Stream : ITvStreamPublisher
    {
        public List<TvState> States { get; } = [];

        public void PublishState(TvState state) => States.Add(state);

        public void PublishShortcuts(IReadOnlyList<TvShortcut> shortcuts)
        {
        }

        public void PublishWatchdog(TvWatchdogEntry entry)
        {
        }
    }

    private static AgentPresenceInfo Presence(string agentId, bool connected) =>
        new(agentId, connected, connected ? DateTimeOffset.UtcNow : null, null, [], null);

    private static TvAgentBinding Saved(string slug) => new(slug, "TV", TvAgentSource.Saved);

    [Fact]
    public void WithAKnownValue_TheBoundAgentPresenceIsPublishedAtOnce_WithoutReading()
    {
        var resolver = new Resolver(Saved("pc-novo"));
        var stream = new Stream();
        var listener = new TvPresenceListener(resolver, new InMemoryTvStateStore(), stream, NullLogger<TvPresenceListener>.Instance);

        listener.OnPresenceChanged(Presence("pc-novo", connected: true));

        stream.States.Should().ContainSingle().Which.AgentOnline.Should().BeTrue();
        resolver.Reads.Should().Be(0, "quem roda dentro da conexão do agente não consulta o banco");
    }

    [Fact]
    public void AnotherAgent_IsIgnored_EvenIfItWasTheOldOne()
    {
        var stream = new Stream();
        var listener = new TvPresenceListener(
            new Resolver(Saved("pc-novo")), new InMemoryTvStateStore(), stream, NullLogger<TvPresenceListener>.Instance);

        listener.OnPresenceChanged(Presence("pc-antigo", connected: true));

        stream.States.Should().BeEmpty();
    }

    [Fact]
    public void WithNothingConfigured_NothingIsPublished()
    {
        var stream = new Stream();
        var listener = new TvPresenceListener(
            new Resolver(TvAgentBinding.NotConfigured), new InMemoryTvStateStore(), stream, NullLogger<TvPresenceListener>.Instance);

        listener.OnPresenceChanged(Presence("pc-casa", connected: true));

        stream.States.Should().BeEmpty();
    }

    [Fact]
    public async Task WithoutAKnownValueYet_TheDecisionWaitsForTheReadInTheBackground_AndIsNotLost()
    {
        var read = new TaskCompletionSource<TvAgentBinding>();
        var stream = new Stream();
        var listener = new TvPresenceListener(
            new Resolver(last: null, read), new InMemoryTvStateStore(), stream, NullLogger<TvPresenceListener>.Instance);

        listener.OnPresenceChanged(Presence("pc-novo", connected: true));
        stream.States.Should().BeEmpty("a conexão do agente não espera pela leitura");

        read.SetResult(Saved("pc-novo"));
        await WaitAsync(() => stream.States.Count == 1);

        stream.States.Single().AgentOnline.Should().BeTrue();
    }

    [Fact]
    public async Task AnExpiredGraceAndAReconnect_ArePublishedInTheOrderTheyArrived()
    {
        var read = new TaskCompletionSource<TvAgentBinding>(TaskCreationOptions.RunContinuationsAsynchronously);
        var resolver = new Resolver(last: null, read);
        var stream = new Stream();
        var state = new InMemoryTvStateStore();
        state.NoteOnline("pc-novo", true);
        var listener = new TvPresenceListener(
            resolver, state, stream, NullLogger<TvPresenceListener>.Instance);

        listener.OnPresenceChanged(Presence("pc-novo", connected: false));
        listener.OnPresenceChanged(Presence("pc-novo", connected: true));
        resolver.Reads.Should().Be(1, "a reconexão aguarda a publicação da queda anterior");

        read.SetResult(Saved("pc-novo"));
        await WaitAsync(() => stream.States.Count == 2);

        stream.States.Select(s => s.AgentOnline).Should().Equal(false, true);
    }

    [Fact]
    public async Task WhenTheBackgroundReadFails_NothingBreaks()
    {
        var read = new TaskCompletionSource<TvAgentBinding>();
        var stream = new Stream();
        var listener = new TvPresenceListener(
            new Resolver(last: null, read), new InMemoryTvStateStore(), stream, NullLogger<TvPresenceListener>.Instance);

        listener.OnPresenceChanged(Presence("pc-novo", connected: true));
        read.SetException(new InvalidOperationException("banco fora do ar"));
        await Task.Delay(50, TestContext.Current.CancellationToken);

        stream.States.Should().BeEmpty();
    }

    [Fact]
    public async Task WhenTheBackgroundReadFails_LogsOnlyTheErrorType_NeverTheExceptionOrItsMessage()
    {
        var read = new TaskCompletionSource<TvAgentBinding>();
        var logger = new CapturingLogger<TvPresenceListener>();
        var listener = new TvPresenceListener(
            new Resolver(last: null, read), new InMemoryTvStateStore(), new Stream(), logger);

        listener.OnPresenceChanged(Presence("pc-novo", connected: true));
        read.SetException(new InvalidOperationException("Host=ep-segredo.neon.tech;Password=senha-do-banco"));
        await WaitAsync(() => logger.Lines.Count == 1);

        var line = logger.Lines.Single();
        line.Exception.Should().BeNull("a exceção inteira carrega a mensagem do driver");
        line.Message.Should().Contain(nameof(InvalidOperationException));
        logger.Everything.Should().NotContain("ep-segredo").And.NotContain("senha-do-banco");
    }

    [Fact]
    public async Task CleanupDelivery_CoalescesConcurrentAnnouncementsPerAgent_IntoAtMostOneInFlightAndOneRedelivery()
    {
        var publisher = new BlockingCleanupPublisher();
        using var provider = new ServiceCollection()
            .AddSingleton<ITvCleanupSettingsPublisher>(publisher)
            .BuildServiceProvider();
        var listener = new TvPresenceListener(
            new Resolver(Saved("pc-novo")), new InMemoryTvStateStore(), new Stream(),
            NullLogger<TvPresenceListener>.Instance, provider.GetRequiredService<IServiceScopeFactory>());

        var info = new AgentPresenceInfo(
            "pc-novo", true, DateTimeOffset.UtcNow, "2.0.0", [CleanupSettingsPublisher.Capability], null);

        for (var i = 0; i < 10; i++)
        {
            listener.OnPresenceChanged(info with { AgentVersion = $"2.0.{i}" });
        }

        await WaitAsync(() => publisher.EnteredCount == 1);
        await Task.Delay(50, TestContext.Current.CancellationToken);

        publisher.EnteredCount.Should().Be(1, "no máximo uma entrega fica em voo por agente");
        publisher.MaxConcurrentFor("pc-novo").Should().Be(1);

        publisher.ReleaseFirst();
        await WaitAsync(() => publisher.CompletedCount == 2);
        await Task.Delay(50, TestContext.Current.CancellationToken);

        publisher.EnteredCount.Should().Be(2, "todos os anúncios intermediários coalescem numa única reentrega");
        publisher.MaxConcurrentFor("pc-novo").Should().Be(1);
    }

    [Fact]
    public async Task CleanupDelivery_DifferentAgentsDeliverConcurrently_WithoutBlockingEachOther()
    {
        var publisher = new BlockingCleanupPublisher();
        using var provider = new ServiceCollection()
            .AddSingleton<ITvCleanupSettingsPublisher>(publisher)
            .BuildServiceProvider();
        var listener = new TvPresenceListener(
            new Resolver(TvAgentBinding.NotConfigured), new InMemoryTvStateStore(), new Stream(),
            NullLogger<TvPresenceListener>.Instance, provider.GetRequiredService<IServiceScopeFactory>());

        listener.OnPresenceChanged(new AgentPresenceInfo(
            "pc-um", true, DateTimeOffset.UtcNow, "2.0.0", [CleanupSettingsPublisher.Capability], null));
        listener.OnPresenceChanged(new AgentPresenceInfo(
            "pc-dois", true, DateTimeOffset.UtcNow, "2.0.0", [CleanupSettingsPublisher.Capability], null));

        await WaitAsync(() => publisher.EnteredCount == 2);
        publisher.CurrentAgents.Should().BeEquivalentTo(["pc-um", "pc-dois"]);

        publisher.ReleaseAll();
        await WaitAsync(() => publisher.CompletedCount == 2);
    }

    [Fact]
    public async Task WhenCleanupDeliveryFails_LogsAWarningWithOnlyTheErrorType_NeverTheExceptionOrItsMessage()
    {
        using var provider = new ServiceCollection()
            .AddSingleton<ITvCleanupSettingsPublisher>(new FailingCleanupPublisher(
                new InvalidOperationException("Host=ep-segredo.neon.tech;Password=senha-do-banco")))
            .BuildServiceProvider();
        var logger = new CapturingLogger<TvPresenceListener>();
        var listener = new TvPresenceListener(
            new Resolver(Saved("pc-novo")), new InMemoryTvStateStore(), new Stream(),
            logger, provider.GetRequiredService<IServiceScopeFactory>());

        listener.OnPresenceChanged(new AgentPresenceInfo(
            "pc-novo", true, DateTimeOffset.UtcNow, "2.0.0", [CleanupSettingsPublisher.Capability], null));
        // A leitura da TV em segundo plano também registra (o provider do teste não tem o TvDbContext): só a linha da limpeza interessa.
        await WaitAsync(() => logger.Lines.ToArray().Any(l => l.Message.Contains("limpeza", StringComparison.Ordinal)));

        var line = logger.Lines.ToArray().Single(l => l.Message.Contains("limpeza", StringComparison.Ordinal));
        line.Level.Should().Be(LogLevel.Warning);
        line.Exception.Should().BeNull("a exceção inteira carrega a mensagem do driver");
        line.Message.Should().Contain(nameof(InvalidOperationException));
        logger.Everything.Should().NotContain("ep-segredo").And.NotContain("senha-do-banco");
    }

    [Fact]
    public async Task CleanupDelivery_CoalescedRedelivery_LogsItsFailureAgainstTheLatestSession()
    {
        var publisher = new FailingAfterReleaseCleanupPublisher();
        using var provider = new ServiceCollection()
            .AddSingleton<ITvCleanupSettingsPublisher>(publisher)
            .BuildServiceProvider();
        var logger = new CapturingLogger<TvPresenceListener>();
        var listener = new TvPresenceListener(
            new Resolver(Saved("pc-novo")), new InMemoryTvStateStore(), new Stream(),
            logger, provider.GetRequiredService<IServiceScopeFactory>());
        var info = new AgentPresenceInfo(
            "pc-novo", true, DateTimeOffset.UtcNow, "2.0.0", [CleanupSettingsPublisher.Capability], null);
        var first = Guid.NewGuid();
        var superseded = Guid.NewGuid();
        var latest = Guid.NewGuid();

        listener.OnPresenceChanged(info with { SessionId = first });
        listener.OnPresenceChanged(info with { SessionId = superseded });
        listener.OnPresenceChanged(info with { SessionId = latest });
        publisher.Release();
        await WaitAsync(() => !listener.IsCleanupInFlight("pc-novo"));

        var lines = logger.Lines.ToArray().Where(l => l.Message.Contains("limpeza", StringComparison.Ordinal)).ToArray();
        lines.Should().HaveCount(2);
        lines[0].Message.Should().Contain(first.ToString());
        lines[1].Message.Should().Contain(latest.ToString());
    }

    private sealed class FailingAfterReleaseCleanupPublisher : ITvCleanupSettingsPublisher
    {
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public void Release() => _release.TrySetResult();

        public async Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default)
        {
            await _release.Task.WaitAsync(cancellationToken);
            throw new InvalidOperationException();
        }

        public Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private sealed class FailingCleanupPublisher(Exception failure) : ITvCleanupSettingsPublisher
    {
        public Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default) =>
            Task.FromException(failure);

        public Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default) =>
            Task.FromException(failure);
    }

    private sealed class BlockingCleanupPublisher : ITvCleanupSettingsPublisher
    {
        private readonly TaskCompletionSource _firstRelease = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _allRelease = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly ConcurrentDictionary<string, int> _inFlight = new(StringComparer.Ordinal);
        private readonly ConcurrentDictionary<string, int> _maxInFlight = new(StringComparer.Ordinal);
        private int _entered;
        private int _completed;

        public int EnteredCount => Volatile.Read(ref _entered);
        public int CompletedCount => Volatile.Read(ref _completed);
        public IReadOnlyCollection<string> CurrentAgents => [.. _inFlight.Where(kv => kv.Value > 0).Select(kv => kv.Key)];

        public int MaxConcurrentFor(string agentSlug) => _maxInFlight.GetValueOrDefault(agentSlug);

        public void ReleaseFirst() => _firstRelease.TrySetResult();

        public void ReleaseAll()
        {
            _firstRelease.TrySetResult();
            _allRelease.TrySetResult();
        }

        public async Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default)
        {
            var slug = agentSlug ?? string.Empty;
            var current = _inFlight.AddOrUpdate(slug, 1, (_, c) => c + 1);
            _maxInFlight.AddOrUpdate(slug, current, (_, max) => Math.Max(max, current));
            try
            {
                var order = Interlocked.Increment(ref _entered);
                if (order == 1)
                {
                    await _firstRelease.Task.WaitAsync(cancellationToken);
                }
                else if (order == 2 && !_allRelease.Task.IsCompleted && _firstRelease.Task.IsCompleted)
                {
                    // Segunda entrega da coalescência só completa quando solta; no teste de agentes distintos ambas esperam.
                }

                if (_inFlight.Count > 1 && !_allRelease.Task.IsCompleted)
                {
                    await _allRelease.Task.WaitAsync(cancellationToken);
                }
            }
            finally
            {
                _inFlight.AddOrUpdate(slug, 0, (_, c) => c - 1);
                Interlocked.Increment(ref _completed);
            }
        }

        public Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default) => Task.CompletedTask;
    }

    private static async Task WaitAsync(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (!condition())
        {
            if (DateTime.UtcNow > deadline)
            {
                throw new TimeoutException("A condição não foi atingida.");
            }

            await Task.Delay(10, TestContext.Current.CancellationToken);
        }
    }
}
