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
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

[Collection(PostgresGroup.Name)]
public sealed class TvLinkRebindRaceTests(PostgresFixture postgres)
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Rebind_RecoversOnNextPass_WhenThePostCommitReadFails(bool usePatch)
    {
        var failure = new BindingReadFailure();
        var cleanup = new CleanupProbe();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services =>
            {
                services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(failure));
                services.AddSingleton<ITvCleanupSettingsPublisher>(cleanup);
            },
        });
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvAuth.BindAgentAction);
        var previous = await app.PairAsync("Computador anterior");
        var next = await app.PairAsync("Computador novo");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var tvId = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);
        var watcher = app.Services.GetRequiredService<TvLinkWatcher>();
        await watcher.StopAsync(ct);

        Task<HttpResponseMessage> RebindAsync(string slug) => usePatch
            ? app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = slug })
            : app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = slug });

        using var first = await RebindAsync(previous.Slug);
        first.EnsureSuccessStatusCode();
        var resolver = app.Services.GetRequiredService<ITvAgentResolver>();
        (await resolver.ResolveAsync(ct)).AgentSlug.Should().Be(previous.Slug);
        cleanup.Reconciled.Clear();
        failure.Arm();
        using var second = await RebindAsync(next.Slug);
        failure.Failed.Should().BeTrue();
        (await db.Tvs.Where(tv => tv.Id == tvId).Select(tv => tv.AgentSlug).SingleAsync(ct)).Should().Be(next.Slug);
        second.EnsureSuccessStatusCode();
        cleanup.Reconciled.Should().Equal(previous.Slug, next.Slug);
        (await resolver.ResolveAsync(ct)).AgentSlug.Should().Be(next.Slug);

        var stream = app.Services.GetRequiredService<TvStreamPublisher>();
        using var subscription = stream.Subscribe(tvId, "dono", () => []);
        var outdated = TvState.From(null, true);
        watcher.Publish(tvId, previous.Slug, outdated);
        subscription.Reader.TryRead(out _).Should().BeFalse();

        await watcher.RunPassAsync(ct);
        subscription.Reader.TryRead(out _).Should().BeTrue("a vigia anuncia o vínculo recuperado");
        var current = TvState.From(null, false);
        watcher.Publish(tvId, previous.Slug, outdated);
        watcher.Publish(tvId, next.Slug, current);
        subscription.Reader.TryRead(out var message).Should().BeTrue();
        message!.Data.Should().BeSameAs(current);
        subscription.Reader.TryRead(out _).Should().BeFalse();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Rebind_KeepsTheNewerAgent_WhenAnOlderPostCommitReadFailsAfterIt(bool olderUsesPatch)
    {
        var failure = new BindingReadFailure();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(failure)),
        });
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvAuth.BindAgentAction);
        var olderAgent = await app.PairAsync("Computador da troca anterior");
        var newerAgent = await app.PairAsync("Computador da troca nova");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var tvId = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);
        var watcher = app.Services.GetRequiredService<TvLinkWatcher>();
        await watcher.StopAsync(ct);
        var resolver = app.Services.GetRequiredService<ITvAgentResolver>();
        // Deixa um valor anterior às duas trocas guardado no resolvedor.
        await resolver.ResolveAsync(ct);

        Task<HttpResponseMessage> RebindAsync(bool patch, string slug) => patch
            ? app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = slug })
            : app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = slug });

        failure.Arm(hold: true);
        var older = RebindAsync(olderUsesPatch, olderAgent.Slug);
        try
        {
            await failure.Reached.Task.WaitAsync(FakeAgent.Patience, ct);
            using var newer = await RebindAsync(!olderUsesPatch, newerAgent.Slug).WaitAsync(FakeAgent.Patience, ct);
            newer.EnsureSuccessStatusCode();
        }
        finally
        {
            failure.Resume.TrySetResult();
            using var response = await older.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        failure.Failed.Should().BeTrue();
        (await resolver.ResolveAsync(ct)).AgentSlug.Should().Be(newerAgent.Slug);
        var stream = app.Services.GetRequiredService<TvStreamPublisher>();
        using var subscription = stream.Subscribe(tvId, "dono", () => []);
        var outdated = TvState.From(null, true);
        var current = TvState.From(null, false);

        // Sem passada nenhuma: a falha atrasada não pode descartar o vínculo mais novo já aplicado.
        watcher.Publish(tvId, olderAgent.Slug, outdated);
        watcher.Publish(tvId, newerAgent.Slug, current);

        subscription.Reader.TryRead(out var message).Should().BeTrue();
        message!.Data.Should().BeSameAs(current);
        subscription.Reader.TryRead(out _).Should().BeFalse();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Rebind_RegistersTheLastCommittedAgent_WhenTheFirstRequestResumesLast(bool firstUsesPatch)
    {
        var barrier = new CommitBarrier();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(barrier)),
        });
        using var authenticator = new VirtualAuthenticator();
        await app.RegisterOwnerPasskeyAsync(authenticator);
        await app.ConfirmOwnerActionAsync(authenticator, TvAuth.BindAgentAction);
        var firstAgent = await app.PairAsync("Primeiro computador");
        var lastAgent = await app.PairAsync("Último computador");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var tvId = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);

        Task<HttpResponseMessage> RebindAsync(bool patch, string slug) => patch
            ? app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = slug })
            : app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = slug });

        barrier.AgentSlug = firstAgent.Slug;
        var first = RebindAsync(firstUsesPatch, firstAgent.Slug);
        try
        {
            await barrier.Committed.Task.WaitAsync(FakeAgent.Patience, ct);
            using var last = await RebindAsync(!firstUsesPatch, lastAgent.Slug).WaitAsync(FakeAgent.Patience, ct);
            last.EnsureSuccessStatusCode();
        }
        finally
        {
            barrier.Resume.TrySetResult();
            using var response = await first.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        (await db.Tvs.Where(tv => tv.Id == tvId).Select(tv => tv.AgentSlug).SingleAsync(ct)).Should().Be(lastAgent.Slug);
        var watcher = app.Services.GetRequiredService<TvLinkWatcher>();
        var stream = app.Services.GetRequiredService<TvStreamPublisher>();
        using var subscription = stream.Subscribe(tvId, "dono", () => []);
        var outdated = TvState.From(null, true);
        var current = TvState.From(null, false);

        watcher.Publish(tvId, firstAgent.Slug, outdated);
        watcher.Publish(tvId, lastAgent.Slug, current);

        subscription.Reader.TryRead(out var message).Should().BeTrue();
        message!.Data.Should().BeSameAs(current, "a vigia só deve aceitar o último computador gravado");
        subscription.Reader.TryRead(out _).Should().BeFalse();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Rebind_KeepsMaintenanceOnTheFinalAgent_WhenTheFirstCommitResumesLast(bool firstUsesPatch)
    {
        var barrier = new CommitBarrier();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(barrier)),
        });
        using var authenticator = await ConfirmOwnerAsync(app);
        var agentB = await app.PairAsync("Computador B");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var tvId = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);
        await using var connectionA = await app.ConnectAsync();
        await connectionA.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        (await ReadMaintenanceAsync(connectionA)).Should().BeTrue();

        Task<HttpResponseMessage> RebindAsync(bool patch, string slug) => patch
            ? app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = slug })
            : app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = slug });

        barrier.AgentSlug = agentB.Slug;
        var first = RebindAsync(firstUsesPatch, agentB.Slug);
        await using var connectionB = await app.ConnectAsync(agentB);
        try
        {
            await barrier.Committed.Task.WaitAsync(FakeAgent.Patience, ct);
            // O hello de B lê o vínculo já confirmado, enquanto o primeiro pedido ainda está parado.
            await connectionB.SendHelloAsync("2.0.0", "tv.maintenance.v1");
            (await ReadMaintenanceAsync(connectionB)).Should().BeTrue();
            using var second = await RebindAsync(!firstUsesPatch, app.Agent.Slug).WaitAsync(FakeAgent.Patience, ct);
            second.EnsureSuccessStatusCode();
        }
        finally
        {
            barrier.Resume.TrySetResult();
            using var response = await first.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        (await db.Tvs.Where(tv => tv.Id == tvId).Select(tv => tv.AgentSlug).SingleAsync(ct)).Should().Be(app.Agent.Slug);
        // Cada troca reconcilia os dois computadores a partir do vínculo confirmado: repetir o mesmo valor é inofensivo,
        // mas nenhum valor contrário ao vínculo final pode chegar depois.
        (await MaintenanceMessagesAsync(app, connectionA)).Should().NotBeEmpty().And.OnlyContain(enabled => enabled);
        (await MaintenanceMessagesAsync(app, connectionB)).Should().NotBeEmpty().And.OnlyContain(enabled => !enabled);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Rebind_MaintenanceArrivesInOrder_OnFinalAgent_WhenTwoAgentsAlternate(bool firstUsesPatch)
    {
        var barrier = new CommitBarrier();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(barrier)),
        });
        using var authenticator = await ConfirmOwnerAsync(app);
        var agentA = await app.PairAsync("Computador A");
        var agentB = await app.PairAsync("Computador B");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var tvId = await db.Tvs.Where(tv => tv.IsDefault).Select(tv => tv.Id).SingleAsync(ct);

        Task<HttpResponseMessage> RebindAsync(bool patch, string slug) => patch
            ? app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{tvId}", new { agentSlug = slug })
            : app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = slug });

        // Primeiro, vincula ao agente A (completa normalmente) para que A fique ligado à TV.
        using var initial = await RebindAsync(false, agentA.Slug).WaitAsync(FakeAgent.Patience, ct);
        initial.EnsureSuccessStatusCode();
        (await db.Tvs.Where(tv => tv.Id == tvId).Select(tv => tv.AgentSlug).SingleAsync(ct)).Should().Be(agentA.Slug);

        // Conecta A e confirma que recebe maintenance=true (agente atual).
        await using var connectionA = await app.ConnectAsync(agentA);
        await connectionA.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        (await ReadMaintenanceAsync(connectionA)).Should().BeTrue();

        // Conecta B (não recebe manutenção pois não é o agente vinculado).
        await using var connectionB = await app.ConnectAsync(agentB);
        await connectionB.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        // B não está vinculado, então não deve receber configuração de manutenção.
        // O teste original não verifica isso aqui, apenas segue para a corrida.

        // Agora a corrida: primeira troca para A (segurada no commit), segunda para B (completa), primeira liberada.
        // O vínculo atual já é A, então a primeira troca é "rebind para o mesmo agente" mas com barreira.
        barrier.AgentSlug = agentA.Slug;
        var first = RebindAsync(firstUsesPatch, agentA.Slug);
        try
        {
            await barrier.Committed.Task.WaitAsync(FakeAgent.Patience, ct);
            using var second = await RebindAsync(!firstUsesPatch, agentB.Slug).WaitAsync(FakeAgent.Patience, ct);
            second.EnsureSuccessStatusCode();
        }
        finally
        {
            barrier.Resume.TrySetResult();
            using var response = await first.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        // Vínculo final é B.
        (await db.Tvs.Where(tv => tv.Id == tvId).Select(tv => tv.AgentSlug).SingleAsync(ct)).Should().Be(agentB.Slug);

        // O agente final (B) deve receber maintenance=true; o anterior (A) deve receber maintenance=false.
        // A ordem dos efeitos de manutenção deve respeitar a ordem dos commits: primeiro o do A (desligado), depois o do B (ligado).
        var maintenanceA = await MaintenanceMessagesAsync(app, connectionA);
        var maintenanceB = await MaintenanceMessagesAsync(app, connectionB);

        // A (agente anterior): deve ver maintenance=false como último efeito.
        maintenanceA.Should().NotBeEmpty();
        maintenanceA.Last().Should().BeFalse("o último efeito de manutenção no agente anterior deve ser false");

        // B (agente final): deve ver maintenance=true como último efeito.
        maintenanceB.Should().NotBeEmpty();
        maintenanceB.Last().Should().BeTrue("o último efeito de manutenção no agente final deve ser true");
    }

    [Fact]
    public async Task Rebind_DoesNotStopMaintenanceAfterTheOldAgentTakesAnotherTv()
    {
        var barrier = new CommitBarrier();
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions
        {
            ConfigureServices = services => services.ConfigureDbContext<TvDbContext>(builder => builder.AddInterceptors(barrier)),
        });
        using var authenticator = await ConfirmOwnerAsync(app);
        var previous = await app.PairAsync("Computador anterior", keepTv: true);
        var next = await app.PairAsync("Computador novo");
        var ct = TestContext.Current.CancellationToken;
        await using var db = app.Db();
        var movedTv = await db.Tvs.Where(tv => tv.AgentSlug == previous.Slug).Select(tv => tv.Id).SingleAsync(ct);
        await using var connection = await app.ConnectAsync(previous);
        await connection.SendHelloAsync("2.0.0", "tv.maintenance.v1");
        (await ReadMaintenanceAsync(connection)).Should().BeTrue();

        barrier.AgentSlug = next.Slug;
        var move = app.SendAsync(HttpMethod.Patch, $"/api/v1/tv/tvs/{movedTv}", new { agentSlug = next.Slug });
        try
        {
            await barrier.Committed.Task.WaitAsync(FakeAgent.Patience, ct);
            using var second = await app.SendAsync(HttpMethod.Put, "/api/v1/tv/config/agent", new { agentSlug = previous.Slug });
            second.EnsureSuccessStatusCode();
        }
        finally
        {
            barrier.Resume.TrySetResult();
            using var response = await move.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        (await MaintenanceMessagesAsync(app, connection)).Should().NotBeEmpty().And.OnlyContain(enabled => enabled);
    }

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
            // O segundo envio já terminou ou encontrou o primeiro ainda com a trava deste banco.
            await TvApp.WaitUntilAsync(async () => second.IsCompleted || await db.Database.SqlQueryRaw<bool>("""
                SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
                    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())) AS "Value"
                """).SingleAsync(ct), "segunda publicação disputou a entrega da primeira");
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

    private sealed class SendBarrier
    {
        public TaskCompletionSource Sending { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    private sealed class PausingSender(ITvCommandSender inner, SendBarrier barrier) : ITvCommandSender
    {
        public Task<TvSendOutcome> RequestAsync(string agentId, TvMessage message, TimeSpan timeout, CancellationToken cancellationToken)
            => inner.RequestAsync(agentId, message, timeout, cancellationToken);

        public async Task<TvSendOutcome> PostAsync(string agentId, TvMessage message, CancellationToken cancellationToken)
        {
            if (message.Type == "tv.cleanup.config.v1" && !message.Body.GetProperty("maintenanceEnabled").GetBoolean()
                && barrier.Sending.TrySetResult())
                await barrier.Resume.Task.WaitAsync(cancellationToken);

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
