using System.Net;
using System.Text.Json;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using UniOver.BuildingBlocks.Messaging;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.ApprovePairing;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Features.RevokeAgent;
using UniOver.Modules.Devices.Features.Tokens;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Security;
using UniOver.SharedKernel;

namespace UniOver.IntegrationTests.Devices.Pairing;

/// <summary>
/// Quem perde o lugar (revogado à mão ou substituído por um pareamento novo) perde na hora as duas conexões vivas: o canal
/// principal e o do serviço de presença. O barramento destes testes não entrega evento algum: só vale o fechamento direto.
/// </summary>
[Collection(PostgresGroup.Name)]
public sealed class RevokedConnectionsTests(PostgresFixture postgres)
{
    private static readonly string Hash = new('a', 64);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Takeover_ClosesTheMainChannelOfTheReplacedAgent_AndKeepsTheNewOne()
    {
        var hooks = new Hooks();
        await using var app = await StartAsync(hooks);
        var owner = await app.LoginAsync();
        var old = await PairAsync(app, owner);
        app.Time.Advance(TimeSpan.FromSeconds(30));

        // O antigo volta entre a escolha de quem sai e o commit; o novo conecta logo depois do commit, antes do fechamento.
        var oldMain = new ProbeSession(old.Slug);
        var oldPresence = new ProbeSession(old.Slug);
        ProbeSession? newMain = null;
        ProbeSession? newPresence = null;
        AgentReplaced? replaced = null;
        hooks.Published = published =>
        {
            if (published is AgentReplaced happened)
            {
                replaced = happened;
                Connect(app, oldMain, oldPresence);
            }
        };
        hooks.Committed = () =>
        {
            newMain = new ProbeSession(replaced!.NewSlug);
            newPresence = new ProbeSession(replaced.NewSlug);
            Connect(app, newMain, newPresence);
        };

        var (_, newSlug, approved) = await PairAsync(app, owner);

        approved.GetProperty("replacedAgentId").GetGuid().Should().Be(old.Id);
        oldMain.Closes.Should().Equal(AgentCloseReason.Revoked);
        oldPresence.Closes.Should().Equal(AgentCloseReason.Revoked);
        var connections = app.Services.GetRequiredService<AgentConnections>();
        connections.TryGet(old.Slug, out _).Should().BeFalse();

        // O mesmo nome pede o mesmo slug, mas o do revogado continua ocupado: fechar pelo slug antigo não alcança o novo.
        newSlug.Should().NotBe(old.Slug);
        newMain!.Closes.Should().BeEmpty();
        newPresence!.Closes.Should().BeEmpty();
        connections.TryGet(newSlug, out var current).Should().BeTrue();
        current.Should().BeSameAs(newMain);
        app.Services.GetRequiredService<PresenceServiceStates>().TryGetSession(newSlug, out _).Should().BeTrue();
    }

    [Fact]
    public async Task Takeover_WithTheRequestCancelledRightAfterTheCommit_StillClosesBothConnections()
    {
        var hooks = new Hooks();
        await using var app = await StartAsync(hooks);
        var owner = await app.LoginAsync();
        var old = await PairAsync(app, owner);
        app.Time.Advance(TimeSpan.FromSeconds(30));
        var userCode = await StartPairingAsync(app);
        var main = new ProbeSession(old.Slug);
        var presence = new ProbeSession(old.Slug);
        using var request = new CancellationTokenSource();
        hooks.Published = published =>
        {
            if (published is AgentReplaced)
            {
                Connect(app, main, presence);
            }
        };
        hooks.Committed = request.Cancel;

        await using var scope = app.Services.CreateAsyncScope();
        var ownerId = await OwnerIdAsync(app, old.Id);
        var result = await scope.ServiceProvider.GetRequiredService<ApprovePairingHandler>().HandleAsync(
            new ApprovePairingCommand(ownerId, Modules.Devices.Domain.UserCode.Normalize(userCode)!, null, null, [], new ClientInfo(null, null)),
            request.Token);

        request.IsCancellationRequested.Should().BeTrue();
        result.Agent!.ReplacedAgentId.Should().Be(old.Id);
        main.Closes.Should().Equal(AgentCloseReason.Revoked);
        presence.Closes.Should().Equal(AgentCloseReason.Revoked);
    }

    [Fact]
    public async Task Revoke_WithTheRequestCancelledRightAfterTheCommit_StillClosesBothConnections()
    {
        var hooks = new Hooks();
        await using var app = await StartAsync(hooks);
        var agent = await PairAsync(app, await app.LoginAsync());
        var main = new ProbeSession(agent.Slug);
        var presence = new ProbeSession(agent.Slug);
        Connect(app, main, presence);
        using var request = new CancellationTokenSource();
        hooks.Committed = request.Cancel;

        await using var scope = app.Services.CreateAsyncScope();
        var revoked = await scope.ServiceProvider.GetRequiredService<RevokeAgentHandler>().HandleAsync(
            new RevokeAgentCommand(await OwnerIdAsync(app, agent.Id), agent.Id, null, new ClientInfo(null, null)), request.Token);

        request.IsCancellationRequested.Should().BeTrue();
        revoked.Should().BeTrue();
        main.Closes.Should().Equal(AgentCloseReason.Revoked);
        presence.Closes.Should().Equal(AgentCloseReason.Revoked);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task WhenTheMainChannelFailsToClose_ThePresenceStillCloses_AndTheCallerGetsSuccess(bool takeover)
    {
        var hooks = new Hooks();
        await using var app = await StartAsync(
            hooks, services => services.Replace(ServiceDescriptor.Singleton<IAgentSessionCloser, FailingCloser>()));
        var owner = await app.LoginAsync();
        var old = await PairAsync(app, owner);
        app.Time.Advance(TimeSpan.FromSeconds(30));
        var presence = new ProbeSession(old.Slug);
        Connect(app, main: null, presence);

        if (takeover)
        {
            var (_, _, approved) = await PairAsync(app, owner);
            approved.GetProperty("replacedAgentId").GetGuid().Should().Be(old.Id);
        }
        else
        {
            using var response = await app.RevokeRawAsync(owner, old.Id);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        presence.Closes.Should().Equal(AgentCloseReason.Revoked);
        FailingCloser.CallsFor(app).Should().Be(1, "o canal principal foi mesmo tentado");
    }

    private Task<DevicesApp> StartAsync(Hooks hooks, Action<IServiceCollection>? more = null) =>
        DevicesApp.StartAsync(postgres, new DevicesAppOptions
        {
            RequireStepUp = false,
            ConfigureServices = services =>
            {
                services.Replace(ServiceDescriptor.Scoped<IEventBus>(_ => new HookedEventBus(hooks)));
                var cache = services.Last(s => s.ServiceType == typeof(IDeviceTokenCache));
                services.Replace(ServiceDescriptor.Singleton<IDeviceTokenCache>(provider => new HookedTokenCache(Original(cache, provider), hooks)));
                more?.Invoke(services);
            },
        });

    private static IDeviceTokenCache Original(ServiceDescriptor descriptor, IServiceProvider provider) =>
        (IDeviceTokenCache)(descriptor.ImplementationFactory?.Invoke(provider)
            ?? ActivatorUtilities.CreateInstance(provider, descriptor.ImplementationType!));

    private static void Connect(DevicesApp app, ProbeSession? main, ProbeSession presence)
    {
        if (main is not null)
        {
            app.Services.GetRequiredService<AgentConnections>().Attach(main, app.Time.GetUtcNow());
        }

        var states = app.Services.GetRequiredService<PresenceServiceStates>();
        using var admission = states.BeginAdmission();
        states.TryAttach(presence, admission, out _).Should().BeTrue();
    }

    private static async Task<Guid> OwnerIdAsync(DevicesApp app, Guid agentId)
    {
        await using var db = app.Db();
        return await db.Agents.Where(a => a.Id == agentId).Select(a => a.PairedBy).SingleAsync(Ct);
    }

    private static async Task<string> StartPairingAsync(DevicesApp app)
    {
        using var start = await app.SendAsync(
            HttpMethod.Post, "/api/v1/devices/pairing/start",
            new { agentName = "PC Casa", platform = "windows", agentVersion = "0.2.0", machineHash = Hash });
        start.StatusCode.Should().Be(HttpStatusCode.OK);
        return (await DevicesApp.JsonAsync(start)).GetProperty("userCode").GetString()!;
    }

    private static async Task<(Guid Id, string Slug, JsonElement Approved)> PairAsync(DevicesApp app, LoggedIn owner)
    {
        var approved = await app.ApproveAsync(owner, await StartPairingAsync(app));
        return (approved.GetProperty("id").GetGuid(), approved.GetProperty("slug").GetString()!, approved);
    }

    /// <summary>Os dois instantes que os testes ocupam: o evento gravado (antes do commit) e o token invalidado (logo depois dele).</summary>
    private sealed class Hooks
    {
        public Action<IIntegrationEvent>? Published { get; set; }

        public Action? Committed { get; set; }
    }

    private sealed class HookedEventBus(Hooks hooks) : IEventBus
    {
        public Task PublishAsync(IIntegrationEvent integrationEvent, CancellationToken cancellationToken = default)
        {
            hooks.Published?.Invoke(integrationEvent);
            return Task.CompletedTask;
        }
    }

    private sealed class HookedTokenCache(IDeviceTokenCache inner, Hooks hooks) : IDeviceTokenCache
    {
        public bool TryGet(string key, out DeviceTokenValidation validation) => inner.TryGet(key, out validation);

        public void Store(string key, DeviceTokenValidation validation) => inner.Store(key, validation);

        public void Invalidate(Guid agentId)
        {
            inner.Invalidate(agentId);
            hooks.Committed?.Invoke();
        }
    }

    private sealed class FailingCloser : IAgentSessionCloser
    {
        private int _calls;

        public static int CallsFor(DevicesApp app) => ((FailingCloser)app.Services.GetRequiredService<IAgentSessionCloser>())._calls;

        public Task CloseAsync(string agentId, AgentCloseReason reason, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _calls);
            throw new InvalidOperationException("falha simulada no fechamento");
        }
    }

    /// <summary>Uma conexão que respeita o cancelamento: com o token cancelado ela não chega a fechar.</summary>
    private sealed class ProbeSession(string agentId) : IAgentSession
    {
        public string AgentId { get; } = agentId;

        public List<AgentCloseReason> Closes { get; } = [];

        public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) => ValueTask.FromResult<byte[]?>(null);

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) => ValueTask.FromResult(true);

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            Closes.Add(reason);
            return Task.CompletedTask;
        }

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
