using System.Data.Common;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Persistence;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Transport.WebSocket;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// The limits of a change of connection and of a shutdown: a slow database, a command that leaves at the instant of the change and
/// the values of the configuration never leave a link behind nor hold the server.
/// </summary>
public sealed class HandoverLimitsTests
{
    private const string Pc = "pc-casa";
    private const string Restart = "transport.restart.v1";
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task AConnectionCancelledWhileItIsRecorded_LeavesTheTable_AndThePreviousLinkIsClosed()
    {
        var rig = new RestartRig();
        var database = new SilentDatabase();
        var previous = rig.Connect(Pc);
        var fresh = new RecordingSession(Pc);
        using var stopping = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        var running = HubOn(rig, database).RunSessionAsync(fresh, stopping.Token);
        await database.Asked.WaitAsync(Patience, Ct);
        rig.Connections.IsCurrent(fresh).Should().BeTrue();
        await stopping.CancelAsync();
        await Task.WhenAny(running, Task.Delay(Patience, Ct));

        rig.Connections.TryGet(Pc, out _).Should().BeFalse("a link that ended must not take commands");
        fresh.Closes.Should().Equal(AgentCloseReason.Shutdown);
        previous.Closes.Should().Equal(AgentCloseReason.Replaced);
        running.IsCompletedSuccessfully.Should().BeTrue();
    }

    [Fact]
    public async Task ADatabaseThatNeverAnswers_DoesNotHoldTheShutdown()
    {
        var rig = new RestartRig();
        var database = new SilentDatabase();
        var link = rig.Connect(Pc, Restart);

        var stopping = HubOn(rig, database).NotifyServerRestartAsync(CancellationToken.None);
        await database.Asked.WaitAsync(Patience, Ct);
        await RestartRig.SettleAsync();
        link.Closes.Should().Equal([AgentCloseReason.ServerRestart], "the agents do not wait for the database");
        rig.Time.Advance(TimeSpan.FromSeconds(20));

        await stopping.WaitAsync(Patience, Ct);
    }

    [Fact]
    public async Task TheTransport_DoesNotCloseALink_WhileTheAgentMayStillMove()
    {
        // The close of the transport runs on the real clock: without the swap wait in its sum it would come after one second.
        var options = Options.Create(new DevicesTransportOptions { SwapWaitSeconds = 3, DrainWaitSeconds = 0, CloseGraceSeconds = 0 });
        var socket = new FakeWebSocket(sendHangs: false, abortUnblocksSend: true);
        using var stopping = new CancellationTokenSource();
        using var gone = new CancellationTokenSource();
        var transport = new WebSocketAgentTransport(options, new Lifetime(stopping.Token));
        var context = new DefaultHttpContext { RequestAborted = gone.Token };
        context.Features.Set<IHttpWebSocketFeature>(new SocketFeature(socket));
        context.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(DeviceAuth.SlugClaim, Pc)], "test"));
        var request = transport.HandleAsync(context);

        await stopping.CancelAsync();
        await Task.Delay(TimeSpan.FromSeconds(2), Ct);

        socket.Closes.Should().BeEmpty("the hub waits three seconds for the agent to reach the next server");
        await gone.CancelAsync();
        await request.WaitAsync(Patience, Ct);
    }

    [Fact]
    public async Task ALinkThatLeavesByHandover_TakesNoNewCommand_WhileItsLastReplyIsAwaited()
    {
        var rig = new RestartRig();
        var previous = rig.Connect(Pc, "agent.handover.v1");
        var running = Guid.CreateVersion7();
        using var first = rig.Correlator.Expect(Pc, running);
        first.TryBeginSend(previous).Should().BeTrue();

        var fresh = new CandidateSession(Pc);
        var session = rig.Hub.RunSessionAsync(fresh, Ct);
        await UntilAsync(() => rig.Connections.IsCurrent(fresh));
        await RestartRig.SettleAsync();

        using var late = rig.Correlator.Expect(Pc, Guid.CreateVersion7());
        late.TryBeginSend(previous).Should().BeFalse("its reply could come after the close");
        previous.Closes.Should().BeEmpty("the command that was running still has its reply to give");
        late.TryBeginSend(fresh).Should().BeTrue();

        rig.Correlator.TryComplete(Pc, running, new AgentReply(running, true, null)).Should().BeTrue();
        rig.Time.Advance(TimeSpan.FromMilliseconds(100));
        await UntilAsync(() => previous.Closes.Count > 0);
        previous.Closes.Should().Equal(AgentCloseReason.Handover);
        fresh.End();
        await session.WaitAsync(Patience, Ct);
    }

    [Fact]
    public async Task ALiveCommandRefusedByTheLinkThatLeaves_GoesThroughTheNewOneAtOnce()
    {
        var rig = new RestartRig();
        var fresh = new RecordingSession(Pc);
        var previous = new ReplacedOnSendSession(Pc, () =>
        {
            rig.Connections.Attach(fresh, rig.Time.GetUtcNow());
            rig.Connections.RecordHello(fresh, "2.0.0", [], rig.Time.GetUtcNow());
        });
        rig.Connections.Attach(previous, rig.Time.GetUtcNow());
        rig.Connections.RecordHello(previous, "1.0.0", [], rig.Time.GetUtcNow());
        var gateway = new AgentGateway(
            rig.Connections, rig.Factory, rig.Correlator, rig.Options, rig.Time, NullLogger<AgentGateway>.Instance);
        var command = new OutboundMessage("tv.wake.v1", JsonDocument.Parse("{}").RootElement.Clone(), AgentDelivery.Immediate);

        var sent = await gateway.SendAsync(Pc, command, Ct).WaitAsync(Patience, Ct);

        sent.IsSuccess.Should().BeTrue("the agent is connected, by the new link");
        fresh.Sent.Should().ContainSingle();
    }

    [Theory]
    [InlineData(3, 5, 2, 30, true)]
    [InlineData(60, 60, 2, 30, false)]
    [InlineData(3, 5, 10, 30, false)]
    [InlineData(3, 5, 2, 10, false)]
    [InlineData(60, 60, 2, 150, true)]
    public void TheWaitsOfAShutdown_MustFitInTheLimitOfTheHost(int swap, int drain, int grace, int host, bool valid)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Modules:Devices:Transport:SwapWaitSeconds"] = $"{swap}",
            ["Modules:Devices:Transport:DrainWaitSeconds"] = $"{drain}",
            ["Modules:Devices:Transport:CloseGraceSeconds"] = $"{grace}",
        }).Build();
        var services = new ServiceCollection();
        services.Configure<HostOptions>(options => options.ShutdownTimeout = TimeSpan.FromSeconds(host));
        services.AddDevicesTransport(configuration);
        using var provider = services.BuildServiceProvider();

        var read = () => provider.GetRequiredService<IOptions<DevicesTransportOptions>>().Value;

        if (valid)
        {
            read.Should().NotThrow();
        }
        else
        {
            read.Should().Throw<OptionsValidationException>();
        }
    }

    private static AgentHub HubOn(RestartRig rig, SilentDatabase database)
    {
        var scopes = new ServiceCollection()
            .AddDbContext<DevicesDbContext>(options => options.UseNpgsql("Host=unused.invalid").AddInterceptors(database))
            .BuildServiceProvider()
            .GetRequiredService<IServiceScopeFactory>();
        return new AgentHub(
            new AgentEnvelopeValidator(),
            rig.Factory,
            rig.Connections,
            new AgentPresencePersistence(scopes, NullLogger<AgentPresencePersistence>.Instance),
            rig.Correlator,
            new InMemoryAgentLogReports(rig.Time),
            scopes,
            rig.Options,
            rig.Time,
            NullLogger<AgentHub>.Instance);
    }

    private static async Task UntilAsync(Func<bool> condition)
    {
        for (var i = 0; i < 500 && !condition(); i++)
        {
            await Task.Delay(10, Ct);
        }

        condition().Should().BeTrue("the condition should have been reached");
    }

    /// <summary>A database whose first connection never opens: only the cancellation ends the wait. The ones after it fail at once.</summary>
    private sealed class SilentDatabase : DbConnectionInterceptor
    {
        private readonly TaskCompletionSource _asked = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Asked => _asked.Task;

        public override async ValueTask<InterceptionResult> ConnectionOpeningAsync(
            DbConnection connection, ConnectionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            if (!_asked.TrySetResult())
            {
                throw new InvalidOperationException("The database is not there.");
            }

            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            return result;
        }
    }

    /// <summary>The new version of the agent: its first frame asks for the handover, and then it only listens.</summary>
    private sealed class CandidateSession(string agentId) : IAgentSession
    {
        private readonly RecordingSession _session = new(agentId);
        private byte[]? _hello = Encoding.UTF8.GetBytes(new JsonObject
        {
            ["v"] = 1,
            ["id"] = Guid.CreateVersion7().ToString(),
            ["type"] = "agent.hello.v1",
            ["source"] = $"agent:{agentId}",
            ["target"] = "api",
            ["ts"] = "2026-11-10T12:00:00Z",
            ["correlationId"] = null,
            ["body"] = new JsonObject
            {
                ["agentVersion"] = "2.0.0",
                ["capabilities"] = new JsonArray(),
                ["handover"] = true,
                ["instanceId"] = Guid.CreateVersion7().ToString(),
            },
        }.ToJsonString());

        public string AgentId => _session.AgentId;

        public bool IsHandoverCandidate => true;

        public void End() => _session.End();

        public async ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) =>
            Interlocked.Exchange(ref _hello, null) ?? await _session.ReceiveAsync(cancellationToken);

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken) =>
            _session.SendAsync(envelope, cancellationToken);

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken) =>
            _session.CloseAsync(reason, cancellationToken);

        public ValueTask DisposeAsync() => _session.DisposeAsync();
    }

    /// <summary>A link that is replaced at the instant a command reaches it, and so refuses the command.</summary>
    private sealed class ReplacedOnSendSession(string agentId, Action replace) : IAgentSession
    {
        public string AgentId { get; } = agentId;

        public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) => ValueTask.FromResult<byte[]?>(null);

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken)
        {
            replace();
            return ValueTask.FromResult(false);
        }

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken) => Task.CompletedTask;

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private sealed class SocketFeature(System.Net.WebSockets.WebSocket socket) : IHttpWebSocketFeature
    {
        public bool IsWebSocketRequest => true;

        public Task<System.Net.WebSockets.WebSocket> AcceptAsync(WebSocketAcceptContext context) => Task.FromResult(socket);
    }

    private sealed class Lifetime(CancellationToken stopping) : IHostApplicationLifetime
    {
        public CancellationToken ApplicationStarted => CancellationToken.None;

        public CancellationToken ApplicationStopping => stopping;

        public CancellationToken ApplicationStopped => CancellationToken.None;

        public void StopApplication()
        {
        }
    }
}
