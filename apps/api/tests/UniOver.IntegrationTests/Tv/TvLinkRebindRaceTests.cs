using System.Collections.Concurrent;
using System.Data.Common;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Identity.Passkeys;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Cleanup;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

[Collection(PostgresGroup.Name)]
public sealed partial class TvLinkRebindRaceTests(PostgresFixture postgres)
{






    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Unbind_TurnsMaintenanceOff_OnlyOnTheAgentThatLostItsTv(bool removeTv)
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmOwnerAsync(app);
        var previous = await app.PairAsync("Computador anterior", keepTv: true);
        var next = await app.PairAsync("Computador novo");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var tvId = await db.Tvs.Where(tv => tv.AgentSlug == previous.Slug).Select(tv => tv.Id).SingleAsync(ct);
        var defaultTv = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);
        await using var previousConnection = await app.ConnectAsync(previous);
        await previousConnection.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        (await ReadMaintenanceAsync(previousConnection)).Should().BeTrue();
        await using var nextConnection = await app.ConnectAsync(next);
        await nextConnection.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        (await ReadMaintenanceAsync(nextConnection)).Should().BeFalse();

        // Um computador controla no máximo uma TV: quem já tem uma não assume outra, então o desvínculo é sempre da única.
        using (var taken = await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{defaultTv}", new { agentSlug = previous.Slug }))
            taken.StatusCode.Should().Be(System.Net.HttpStatusCode.Conflict);

        using (var response = removeTv
            ? await app.SendAsync(HttpMethod.Delete, $"/api/v1/tv/tvs/{tvId}")
            : await app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = next.Slug }))
            response.EnsureSuccessStatusCode();

        (await MaintenanceMessagesAsync(app, previousConnection)).Should().Equal(false);
        (await MaintenanceMessagesAsync(app, nextConnection)).Should().Equal(removeTv ? [] : [true]);
    }

    [Fact]
    public async Task MaintenanceChanges_ArriveInOrder_WhenTheFirstSendIsPaused()
    {
        var barrier = new SendBarrier();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.AddSingleton<ITvCommandSender>(provider =>
                new PausingSender(ActivatorUtilities.CreateInstance<DevicesGatewayCommandSender>(provider), barrier)),
        });
        using var authenticator = await ConfirmOwnerAsync(app);
        await using var db = app.Db();
        var ct = TestContext.Current.CancellationToken;
        var tvId = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);
        await using var connection = await app.ConnectAsync();
        await connection.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        (await ReadMaintenanceAsync(connection)).Should().BeTrue();

        Task<HttpResponseMessage> SetMaintenanceAsync(bool enabled) =>
            app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { autoMaintenanceEnabled = enabled });

        var first = SetMaintenanceAsync(false);
        Task<HttpResponseMessage> second;
        try
        {
            await barrier.Sending.Task.WaitAsync(FakeAgent.Patience, ct);
            second = SetMaintenanceAsync(true);
            var publisher = (CleanupSettingsPublisher)app.Services.GetRequiredService<ITvCleanupSettingsPublisher>();
            // A segunda publicação já terminou ou encontrou a primeira ainda com a vez deste computador.
            await TvApp.WaitUntilAsync(
                () => Task.FromResult(second.IsCompleted || publisher.PendingCountFor(app.Agent.Slug) >= 2),
                "segunda publicação disputou a entrega da primeira");
            second.IsCompleted.Should().BeFalse("a segunda entrega aguarda a primeira terminar o envio sem passar à frente");
        }
        finally
        {
            barrier.Resume.TrySetResult();
            using var response = await first.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        using var updated = await second.WaitAsync(FakeAgent.Patience, ct);
        updated.EnsureSuccessStatusCode();
        (await MaintenanceMessagesAsync(app, connection)).Should().Equal(false, true);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task RemoteRebind_DuringTransportWait_KeepsMaintenanceOff(bool reconnect, bool resumeWithoutSession)
    {
        var barrier = new SendBarrier();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.AddSingleton<ITvCommandSender>(provider =>
                new PausingSender(ActivatorUtilities.CreateInstance<DevicesGatewayCommandSender>(provider), barrier)),
        });
        using var authenticator = await ConfirmOwnerAsync(app);
        var next = await app.PairAsync("Computador novo");
        await using var second = app.SecondInstance();
        using var client = second.CreateDefaultClient(new Uri("https://localhost"));
        var ct = TestContext.Current.CancellationToken;
        await using var original = await app.ConnectAsync();
        await original.SendHelloAsync("2.0.0", CleanupSettingsPublisher.MaintenanceCapability);
        (await ReadMaintenanceAsync(original)).Should().BeTrue();

        barrier.PauseEnabled = true;
        var delivery = app.Services.GetRequiredService<ITvCleanupSettingsPublisher>().PublishAsync(app.Agent.Slug, ct);
        try
        {
            await barrier.Sending.Task.WaitAsync(FakeAgent.Patience, ct);
            if (reconnect)
                await original.DisposeAsync();

            await using (var remote = reconnect ? await FakeAgent.ConnectAsync(second.Server, app.Agent.Slug, app.Agent.Token) : null)
            {
                if (remote is not null)
                {
                    await remote.SendHelloAsync("2.0.0", CleanupSettingsPublisher.MaintenanceCapability);
                    (await ReadMaintenanceAsync(remote)).Should().BeTrue();
                }

                using var moved = await app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = next.Slug }, client: client);
                moved.EnsureSuccessStatusCode();
                if (remote is not null)
                    (await ReadMaintenanceAsync(remote)).Should().BeFalse();
            }

            if (resumeWithoutSession)
            {
                var connections = app.Services.GetRequiredService<AgentConnections>();
                await TvApp.WaitUntilAsync(() => !connections.TryGet(app.Agent.Slug, out _), "sessão original encerrada");
                barrier.Resume.TrySetResult();
                // O relógio fica parado: a sessão encerrada não volta, então o envio termina sozinho.
                await delivery.WaitAsync(FakeAgent.Patience, ct);
            }

            await using var returned = reconnect ? await app.ConnectAsync() : null;
            barrier.Resume.TrySetResult();
            await delivery.WaitAsync(FakeAgent.Patience, ct);
            if (returned is null)
            {
                (await MaintenanceMessagesAsync(app, original)).Last().Should().BeFalse("a outra instância confirmou o desvínculo durante o envio");
                return;
            }

            (await MaintenanceMessagesAsync(app, returned)).Should().BeEmpty("a configuração pendente pertencia ao primeiro socket");
            await returned.SendHelloAsync("2.0.0", CleanupSettingsPublisher.MaintenanceCapability);
            (await ReadMaintenanceAsync(returned)).Should().BeFalse();
        }
        finally
        {
            barrier.Resume.TrySetResult();
            await delivery.WaitAsync(FakeAgent.Patience, ct);
        }
    }

    [Fact]
    public async Task PresenceFlood_WithoutSession_CoalescesDeliveries_AndNeverHoldsTransactionOrPoolDuringSend()
    {
        var inPublisher = new AsyncLocal<bool>();
        var connectionProbe = new ConnectionProbe(inPublisher);
        var transactionProbe = new TransactionProbe(inPublisher);
        var sender = new ObservingCleanupSender(connectionProbe, transactionProbe);
        var presenceDrop = new PresenceDropSignal();

        const int presenceGraceSeconds = 150;
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            PresenceGraceSeconds = presenceGraceSeconds,
            ConfigureServices = services =>
            {
                services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(connectionProbe, transactionProbe));
                services.ConfigureDbContext<IdentityDbContext>(builder => builder.AddInterceptors(connectionProbe, transactionProbe));
                services.AddSingleton(provider => ActivatorUtilities.CreateInstance<CleanupSettingsPublisher>(provider));
                services.AddSingleton<ITvCleanupSettingsPublisher>(provider =>
                    new ObservedPublisher(provider.GetRequiredService<CleanupSettingsPublisher>(), inPublisher));
                services.AddSingleton<ITvCommandSender>(provider =>
                {
                    sender.Inner = ActivatorUtilities.CreateInstance<DevicesGatewayCommandSender>(provider);
                    return sender;
                });
                services.AddSingleton<IAgentPresenceListener>(presenceDrop);
            },
        });

        var ct = TestContext.Current.CancellationToken;
        var agentConnections = app.Services.GetRequiredService<AgentConnections>();
        var presenceListeners = app.Services.GetServices<IAgentPresenceListener>().OfType<TvPresenceListener>().ToList();
        presenceListeners.Should().ContainSingle();
        var listener = presenceListeners[0];

        await using (var connection = await app.ConnectAsync())
        {
            await connection.SendHelloAsync("2.0.0", CleanupSettingsPublisher.Capability);
            var initial = await TvApp.NextCommandAsync(connection);
            initial.GetProperty("type").GetString().Should().Be("tv.cleanup.config.v1");
        }

        await TvApp.WaitUntilAsync(() => !agentConnections.TryGet(app.Agent.Slug, out _), "sessão encerrada");
        var presenceExpiresAt = app.Time.GetUtcNow() + TimeSpan.FromSeconds(presenceGraceSeconds);
        app.Presence.Get(app.Agent.Slug)?.Connected.Should().BeTrue("a presença segue na graça sem sessão ativa");
        await TvApp.WaitUntilAsync(
            () => sender.StartedCalls == 1 && !listener.IsCleanupInFlight(app.Agent.Slug),
            "entrega do hello inicial concluída");
        connectionProbe.CurrentOpenConnections.Should().Be(0);
        transactionProbe.CurrentOpenTransactions.Should().Be(0);

        connectionProbe.ResetPeaks();
        transactionProbe.ResetPeaks();
        sender.Reset();

        const int announcements = 20;
        var publisher = app.Services.GetRequiredService<ITvCleanupSettingsPublisher>();
        var serialized = app.Services.GetRequiredService<CleanupSettingsPublisher>();
        try
        {
            // O envio fica retido enquanto o teste olha: nada depende de quanto tempo ele leva.
            sender.Hold();
            for (var i = 0; i < announcements; i++)
            {
                listener.OnPresenceChanged(new AgentPresenceInfo(
                    app.Agent.Slug, true, DateTimeOffset.UtcNow, $"2.0.{i}", [CleanupSettingsPublisher.Capability], null));
            }

            serialized.PendingCountFor(app.Agent.Slug).Should().Be(1, "só uma entrega fica em voo durante N anúncios seguidos");
            await sender.WaitForSendCallAsync(1, FakeAgent.Patience, ct);
            sender.StartedCalls.Should().Be(1);
            connectionProbe.CurrentOpenConnections.Should().Be(0);
            transactionProbe.CurrentOpenTransactions.Should().Be(0);

            sender.Release();
            await TvApp.WaitUntilAsync(() => !listener.IsCleanupInFlight(app.Agent.Slug), "reentrega coalescida concluída");

            sender.StartedCalls.Should().Be(2, "N anúncios seguidos coalescem em 1 entrega em voo e 1 reentrega");
            sender.MaxOpenTransactionsDuringSend.Should().Be(0);
            sender.MaxOpenConnectionsDuringSend.Should().Be(0);
            connectionProbe.MaxOpenConnections.Should().Be(1);
            transactionProbe.MaxOpenTransactions.Should().Be(0, "a leitura do vínculo não abre transação");

            // Mesmo chamando o publicador diretamente em paralelo (sem passar pela coalescência do ouvinte), no máximo
            // uma conexão do pool é aberta por vez e a transação nunca fica aberta durante o envio.
            connectionProbe.ResetPeaks();
            transactionProbe.ResetPeaks();
            sender.Reset();
            sender.Hold();

            var concurrent = Enumerable.Range(0, announcements)
                .Select(_ => publisher.PublishAsync(app.Agent.Slug, ct))
                .ToArray();

            serialized.PendingCountFor(app.Agent.Slug).Should().Be(announcements, "todas as chamadas disputam a vez");
            await sender.WaitForSendCallAsync(1, FakeAgent.Patience, ct);
            connectionProbe.CurrentOpenConnections.Should().Be(0);
            transactionProbe.CurrentOpenTransactions.Should().Be(0);

            // A presença cai com o primeiro envio retido: quem ainda espera a vez só confere a presença quando a recebe.
            // O fim da graça consulta o banco antes de gravar a queda: o relógio fica parado até ela ser anunciada.
            app.Time.Advance(presenceExpiresAt - app.Time.GetUtcNow());
            await presenceDrop.Dropped.WaitAsync(FakeAgent.Patience, ct);
            app.Presence.Get(app.Agent.Slug)?.Connected.Should().BeFalse();
            sender.Release();
            await Task.WhenAll(concurrent).WaitAsync(FakeAgent.Patience, ct);

            sender.StartedCalls.Should().Be(
                1, "as chamadas vão uma de cada vez: as que esperavam atrás da retida já encontram o agente fora e não enviam");
            sender.MaxOpenTransactionsDuringSend.Should().Be(0);
            sender.MaxOpenConnectionsDuringSend.Should().Be(0);
            connectionProbe.MaxOpenConnections.Should().Be(1);
            transactionProbe.MaxOpenTransactions.Should().Be(0, "a leitura do vínculo não abre transação");
        }
        finally
        {
            sender.Release();
        }
    }

    [Fact]
    public async Task CleanupDelivery_WhenThePublisherFails_LogsTheSessionId_WithoutDroppingPresence()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services =>
                services.AddSingleton<ITvCleanupSettingsPublisher>(new FailingCleanupPublisher()),
        });

        await using var connection = await app.ConnectAsync();
        await connection.SendHelloAsync("2.0.0", CleanupSettingsPublisher.Capability);

        await TvApp.WaitUntilAsync(
            () => app.Logs.Lines.Any(l => l.Contains("Falha ao entregar a configuração de limpeza", StringComparison.Ordinal)),
            "falha da entrega registrada");

        var sessionId = app.Presence.Get(app.Agent.Slug)!.SessionId;
        sessionId.Should().NotBeNull();
        var line = app.Logs.Lines.First(l => l.Contains("Falha ao entregar a configuração de limpeza", StringComparison.Ordinal));
        line.Should().Contain(sessionId!.Value.ToString()).And.Contain(nameof(InvalidOperationException));
        line.Should().NotContain("segredo-do-banco", "só o tipo do erro vai para o registro");
        app.Presence.Get(app.Agent.Slug)!.Connected.Should().BeTrue();
    }

    private sealed class FailingCleanupPublisher : ITvCleanupSettingsPublisher
    {
        public Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Password=segredo-do-banco");

        public Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("Password=segredo-do-banco");
    }

    // A queda é anunciada depois de gravada na presença: quem espera este sinal já lê o agente como desconectado.
    private sealed class PresenceDropSignal : IAgentPresenceListener
    {
        private readonly TaskCompletionSource _dropped = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Dropped => _dropped.Task;

        public void OnPresenceChanged(AgentPresenceInfo info)
        {
            if (!info.Connected)
                _dropped.TrySetResult();
        }
    }

    // Marca apenas a chamada ao publicador. O mesmo anúncio também agenda uma leitura de TV para atualizar o SSE.
    private sealed class ObservedPublisher(CleanupSettingsPublisher inner, AsyncLocal<bool> inPublisher) : ITvCleanupSettingsPublisher
    {
        public async Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default)
        {
            inPublisher.Value = true;
            await inner.PublishAsync(agentSlug, cancellationToken);
        }

        public async Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default)
        {
            inPublisher.Value = true;
            await inner.ReconcileAsync(agentSlug, cancellationToken);
        }
    }

    private sealed class ConnectionProbe(AsyncLocal<bool> inPublisher) : DbConnectionInterceptor
    {
        private readonly ConcurrentDictionary<DbConnection, byte> _open = new();
        private int _max;

        public int CurrentOpenConnections => _open.Count;
        public int MaxOpenConnections => Volatile.Read(ref _max);

        public void ResetPeaks() => Interlocked.Exchange(ref _max, _open.Count);

        public override void ConnectionOpened(DbConnection connection, ConnectionEndEventData eventData) => RecordOpen(connection);

        public override Task ConnectionOpenedAsync(
            DbConnection connection, ConnectionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            RecordOpen(connection);
            return Task.CompletedTask;
        }

        public override void ConnectionClosed(DbConnection connection, ConnectionEndEventData eventData) =>
            _open.TryRemove(connection, out _);

        public override Task ConnectionClosedAsync(DbConnection connection, ConnectionEndEventData eventData)
        {
            _open.TryRemove(connection, out _);
            return Task.CompletedTask;
        }

        private void RecordOpen(DbConnection connection)
        {
            if (!inPublisher.Value)
                return;

            _open.TryAdd(connection, 0);
            var count = _open.Count;
            while (true)
            {
                var current = Volatile.Read(ref _max);
                if (count <= current || Interlocked.CompareExchange(ref _max, count, current) == current)
                    break;
            }
        }
    }

    private sealed class TransactionProbe(AsyncLocal<bool> inPublisher) : DbTransactionInterceptor, IDbConnectionInterceptor
    {
        private readonly ConcurrentDictionary<DbTransaction, DbConnection> _open = new();
        private int _max;

        public int CurrentOpenTransactions => _open.Count;
        public int MaxOpenTransactions => Volatile.Read(ref _max);

        public void ResetPeaks() => Interlocked.Exchange(ref _max, _open.Count);

        public override DbTransaction TransactionStarted(
            DbConnection connection, TransactionEndEventData eventData, DbTransaction result)
        {
            RecordStart(connection, result);
            return result;
        }

        public override ValueTask<DbTransaction> TransactionStartedAsync(
            DbConnection connection, TransactionEndEventData eventData, DbTransaction result,
            CancellationToken cancellationToken = default)
        {
            RecordStart(connection, result);
            return ValueTask.FromResult(result);
        }

        public override void TransactionCommitted(DbTransaction transaction, TransactionEndEventData eventData) =>
            _open.TryRemove(transaction, out _);

        public override Task TransactionCommittedAsync(
            DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            _open.TryRemove(transaction, out _);
            return Task.CompletedTask;
        }

        public override void TransactionRolledBack(DbTransaction transaction, TransactionEndEventData eventData) =>
            _open.TryRemove(transaction, out _);

        public override Task TransactionRolledBackAsync(
            DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            _open.TryRemove(transaction, out _);
            return Task.CompletedTask;
        }

        public override void TransactionFailed(DbTransaction transaction, TransactionErrorEventData eventData) =>
            _open.TryRemove(transaction, out _);

        public override Task TransactionFailedAsync(
            DbTransaction transaction, TransactionErrorEventData eventData, CancellationToken cancellationToken = default)
        {
            _open.TryRemove(transaction, out _);
            return Task.CompletedTask;
        }

        // Transações descartadas sem Commit/Rollback explícito (como em leituras de polling sem linhas) não disparam
        // TransactionRolledBack no interceptor; o fechamento da conexão garante que a transação já encerrou.
        public void ConnectionClosed(DbConnection connection, ConnectionEndEventData eventData) =>
            RemoveForConnection(connection);

        public Task ConnectionClosedAsync(DbConnection connection, ConnectionEndEventData eventData)
        {
            RemoveForConnection(connection);
            return Task.CompletedTask;
        }

        private void RemoveForConnection(DbConnection connection)
        {
            foreach (var entry in _open)
            {
                if (ReferenceEquals(entry.Value, connection))
                    _open.TryRemove(entry.Key, out _);
            }
        }

        private void RecordStart(DbConnection connection, DbTransaction transaction)
        {
            if (!inPublisher.Value)
                return;

            _open.TryAdd(transaction, connection);
            var count = _open.Count;
            while (true)
            {
                var current = Volatile.Read(ref _max);
                if (count <= current || Interlocked.CompareExchange(ref _max, count, current) == current)
                    break;
            }
        }
    }

    private sealed class ObservingCleanupSender(ConnectionProbe connections, TransactionProbe transactions) : ITvCommandSender
    {
        private readonly object _gate = new();
        private readonly List<TaskCompletionSource> _callWaiters = [];
        private TaskCompletionSource? _held;
        private int _started;
        private int _maxTxDuringSend;
        private int _maxConnDuringSend;

        public DevicesGatewayCommandSender? Inner { get; set; }
        public int StartedCalls => Volatile.Read(ref _started);
        public int MaxOpenTransactionsDuringSend => Volatile.Read(ref _maxTxDuringSend);
        public int MaxOpenConnectionsDuringSend => Volatile.Read(ref _maxConnDuringSend);

        /// <summary>Retém os envios de limpeza seguintes antes de chegarem ao gateway, até <see cref="Release"/>.</summary>
        public void Hold()
        {
            lock (_gate)
            {
                _held = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            }
        }

        public void Release()
        {
            lock (_gate)
            {
                _held?.TrySetResult();
            }
        }

        public void Reset()
        {
            lock (_gate)
            {
                _started = 0;
                _maxTxDuringSend = 0;
                _maxConnDuringSend = 0;
                _callWaiters.Clear();
            }
        }

        public Task WaitForSendCallAsync(int callNumber, TimeSpan timeout, CancellationToken cancellationToken)
        {
            TaskCompletionSource waiter;
            lock (_gate)
            {
                if (_started >= callNumber)
                    return Task.CompletedTask;

                waiter = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                while (_callWaiters.Count < callNumber)
                    _callWaiters.Add(new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));

                waiter = _callWaiters[callNumber - 1];
            }

            return waiter.Task.WaitAsync(timeout, cancellationToken);
        }

        public Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken)
            => Inner!.RequestAsync(agentId, message, timeout, cancellationToken);

        public async Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken)
        {
            if (message.Type == "tv.cleanup.config.v1")
            {
                RecordPeak(ref _maxTxDuringSend, transactions.CurrentOpenTransactions);
                RecordPeak(ref _maxConnDuringSend, connections.CurrentOpenConnections);
                Task held;
                lock (_gate)
                {
                    held = _held?.Task ?? Task.CompletedTask;
                    _started++;
                    for (var i = 0; i < Math.Min(_started, _callWaiters.Count); i++)
                        _callWaiters[i].TrySetResult();
                }

                await held.WaitAsync(cancellationToken);
                var outcome = await Inner!.PostAsync(agentId, message, cancellationToken);
                RecordPeak(ref _maxTxDuringSend, transactions.CurrentOpenTransactions);
                RecordPeak(ref _maxConnDuringSend, connections.CurrentOpenConnections);
                return outcome;
            }

            return await Inner!.PostAsync(agentId, message, cancellationToken);
        }

        private static void RecordPeak(ref int target, int value)
        {
            while (true)
            {
                var current = Volatile.Read(ref target);
                if (value <= current || Interlocked.CompareExchange(ref target, value, current) == current)
                    break;
            }
        }
    }

    private sealed class SendBarrier
    {
        public bool PauseEnabled { get; set; }
        public TaskCompletionSource Sending { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private sealed class PausingSender(ITvCommandSender inner, SendBarrier barrier) : ITvCommandSender
    {
        public Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken)
            => inner.RequestAsync(agentId, message, timeout, cancellationToken);

        public async Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken)
        {
            if (message.Type == "tv.cleanup.config.v1" && message.Body.GetProperty("maintenanceEnabled").GetBoolean() == barrier.PauseEnabled
                && barrier.Sending.TrySetResult())
            {
                await barrier.Resume.Task.WaitAsync(cancellationToken);
            }

            return await inner.PostAsync(agentId, message, cancellationToken);
        }
    }

    private static async Task<VirtualAuthenticator> ConfirmOwnerAsync(TvApp app)
    {
        var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvAuth.BindAgentAction);
        return authenticator;
    }

    private static async Task<bool> ReadMaintenanceAsync(FakeAgent connection)
    {
        var message = await TvApp.NextCommandAsync(connection);
        message.GetProperty("type").GetString().Should().Be("tv.cleanup.config.v1");
        return message.GetProperty("body").GetProperty("maintenanceEnabled").GetBoolean();
    }

    private static async Task<List<bool>> MaintenanceMessagesAsync(TvApp app, FakeAgent connection)
    {
        // Um comando distinto no mesmo WebSocket delimita todos os efeitos dos pedidos já concluídos.
        var sender = app.Services.GetRequiredService<ITvCommandSender>();
        var marker = new TvMessage("tv.apps.refresh.v1", JsonSerializer.SerializeToElement(new { }));
        (await sender.PostAsync(connection.Slug, marker, TestContext.Current.CancellationToken)).IsDelivered.Should().BeTrue();
        var values = new List<bool>();
        while (true)
        {
            var message = await TvApp.NextCommandAsync(connection);
            if (message.GetProperty("type").GetString() == marker.Type)
                return values;

            message.GetProperty("type").GetString().Should().Be("tv.cleanup.config.v1");
            values.Add(message.GetProperty("body").GetProperty("maintenanceEnabled").GetBoolean());
        }
    }

    private sealed class CommitBarrier : DbTransactionInterceptor
    {
        public string? AgentSlug { get; set; }
        public TaskCompletionSource Committed { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async Task TransactionCommittedAsync(
            DbTransaction transaction, TransactionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            if (AgentSlug is { } slug && eventData.Context!.ChangeTracker.Entries<ConfiguredTv>().Any(entry => entry.Entity.AgentSlug == slug)
                && Committed.TrySetResult())
            {
                // O banco já confirmou a primeira troca, mas o handler ainda não voltou da gravação.
                await Resume.Task.WaitAsync(cancellationToken);
            }
        }
    }

    private sealed class BindingReadFailure : DbCommandInterceptor
    {
        private int _armed;
        public bool Failed { get; private set; }
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        /// <param name="hold">Segura a releitura antes de falhar, até o teste completar <see cref="Resume"/>.</param>
        public void Arm(bool hold = false)
        {
            if (!hold)
            {
                Resume.TrySetResult();
            }

            Interlocked.Exchange(ref _armed, 1);
        }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("""SELECT * FROM "tv"."tvs" WHERE id =""", StringComparison.Ordinal)
                && command.CommandText.Contains("FOR UPDATE", StringComparison.Ordinal)
                && Interlocked.Exchange(ref _armed, 0) == 1)
            {
                Reached.TrySetResult();
                await Resume.Task.WaitAsync(cancellationToken);
                Failed = true;
                throw new InvalidOperationException("Falha simulada na releitura do vínculo.");
            }

            return result;
        }
    }

    private sealed class CleanupProbe : ITvCleanupSettingsPublisher
    {
        public ConcurrentQueue<string> Reconciled { get; } = new();

        public Task PublishAsync(string? agentSlug = null, CancellationToken cancellationToken = default) => Task.CompletedTask;

        public Task ReconcileAsync(string agentSlug, CancellationToken cancellationToken = default)
        {
            Reconciled.Enqueue(agentSlug);
            return Task.CompletedTask;
        }
    }
}
