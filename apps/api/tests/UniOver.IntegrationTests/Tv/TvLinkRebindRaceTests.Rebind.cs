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

public sealed partial class TvLinkRebindRaceTests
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
    public async Task Rebind_KeepsMaintenanceOnTheFinalAgent_WhenTheTwoAgentsAlternate(bool firstUsesPatch)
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
            await connectionB.SendHelloAsync("2.0.0", "tv.maintenance.v1");
            (await ReadMaintenanceAsync(connectionB)).Should().BeTrue();
            using var second = await RebindAsync(!firstUsesPatch, app.Agent.Slug).WaitAsync(FakeAgent.Patience, ct);
            second.EnsureSuccessStatusCode();
            using var third = await RebindAsync(firstUsesPatch, agentB.Slug).WaitAsync(FakeAgent.Patience, ct);
            third.EnsureSuccessStatusCode();
            using var fourth = await RebindAsync(!firstUsesPatch, app.Agent.Slug).WaitAsync(FakeAgent.Patience, ct);
            fourth.EnsureSuccessStatusCode();

            // Cada troca concluída alinha os dois computadores ao vínculo confirmado no envio, inclusive quando A perde a
            // TV na terceira. O primeiro pedido segue parado e ainda não entregou nada.
            (await MaintenanceMessagesAsync(app, connectionA)).Should().Equal(true, false, true);
            (await MaintenanceMessagesAsync(app, connectionB)).Should().Equal(false, true, false);
        }
        finally
        {
            barrier.Resume.TrySetResult();
            using var response = await first.WaitAsync(FakeAgent.Patience, ct);
            response.EnsureSuccessStatusCode();
        }

        var finalTv = await db.Tvs.Where(tv => tv.Id == tvId).SingleAsync(ct);
        finalTv.AgentSlug.Should().Be(app.Agent.Slug);
        finalTv.AutoMaintenanceEnabled.Should().BeTrue("o estado de manutenção da TV deve acompanhar o agente vencedor");
        // O primeiro pedido gravou B, mas volta depois da última troca: ele reconcilia pelo vínculo final, não pelo que
        // gravou. Repetir o valor final é inofensivo; nenhum valor contrário pode chegar depois dele.
        (await MaintenanceMessagesAsync(app, connectionA)).Should().NotBeEmpty().And.OnlyContain(enabled => enabled);
        (await MaintenanceMessagesAsync(app, connectionB)).Should().NotBeEmpty().And.OnlyContain(enabled => !enabled);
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
}
