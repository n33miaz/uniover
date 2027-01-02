using AwesomeAssertions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Transport.WebSocket;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class ServerRestartNoticeTests
{
    private const string Restart = "transport.restart.v1";

    [Fact]
    public async Task OnlyAgentsThatDeclaredTheCapabilityReceiveTheRestartClose_TheOthersKeepTheOldBehavior()
    {
        var rig = new RestartRig();
        var modern = rig.Connect("pc-novo", "transport.keepalive.v1", Restart);
        var old = rig.Connect("pc-velho", "transport.keepalive.v1");

        await rig.Hub.NotifyServerRestartAsync(TestContext.Current.CancellationToken);

        modern.Closes.Should().Equal(AgentCloseReason.ServerRestart);
        old.Closes.Should().BeEmpty("o agente antigo não conhece o 4411: segue recebendo o 1012 quando o serviço parar");
    }

    [Fact]
    public async Task TheNoticeWaitsForTheCommandsInFlight_ThenClosesTheSessions()
    {
        var rig = new RestartRig();
        var session = rig.Connect("pc-casa", Restart);
        var commandId = Guid.CreateVersion7();
        using var pending = rig.Correlator.Expect("pc-casa", commandId);

        var notice = rig.Hub.NotifyServerRestartAsync(TestContext.Current.CancellationToken);
        for (var i = 0; i < 5; i++)
        {
            rig.Time.Advance(TimeSpan.FromMilliseconds(100));
            await RestartRig.SettleAsync();
        }

        session.Closes.Should().BeEmpty("o resultado de um comando só chega pela conexão que o enviou: ele ainda está em curso");
        notice.IsCompleted.Should().BeFalse();

        rig.Correlator.TryComplete("pc-casa", commandId, new AgentReply(commandId, true, null)).Should().BeTrue();
        rig.Time.Advance(TimeSpan.FromMilliseconds(100));
        await notice.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.ServerRestart);
        (await pending.Reply).Ok.Should().BeTrue();
    }

    [Fact]
    public async Task TheNoticeGivesUpWaitingAfterTheDrainWindow_SoAStuckCommandNeverBlocksTheShutdown()
    {
        var rig = new RestartRig(o => o.DrainWaitSeconds = 3);
        var session = rig.Connect("pc-casa", Restart);
        using var pending = rig.Correlator.Expect("pc-casa", Guid.CreateVersion7());

        var notice = rig.Hub.NotifyServerRestartAsync(TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();
        rig.Time.Advance(TimeSpan.FromSeconds(2));
        await RestartRig.SettleAsync();
        session.Closes.Should().BeEmpty();

        for (var i = 0; i < 40 && !notice.IsCompleted; i++)
        {
            rig.Time.Advance(TimeSpan.FromMilliseconds(100));
            await RestartRig.SettleAsync();
        }

        await notice.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        session.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Fact]
    public async Task WithZeroDrainWait_TheAgentsAreToldAtOnce()
    {
        var rig = new RestartRig(o => o.DrainWaitSeconds = 0);
        var session = rig.Connect("pc-casa", Restart);
        using var pending = rig.Correlator.Expect("pc-casa", Guid.CreateVersion7());

        await rig.Hub.NotifyServerRestartAsync(TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Fact]
    public async Task ADrainingInstance_RefusesNewSessions_WithTheClassicRestartClose()
    {
        var rig = new RestartRig();
        await rig.Hub.NotifyServerRestartAsync(TestContext.Current.CancellationToken);
        var late = new RecordingSession("pc-casa");

        await rig.Hub.RunSessionAsync(late, TestContext.Current.CancellationToken);

        late.Closes.Should().Equal(AgentCloseReason.Shutdown); // o hello ainda não chegou: só o 1012, que todo agente entende, serve
        rig.Connections.TryGet("pc-casa", out _).Should().BeFalse("uma sessão aceita agora seria derrubada em seguida");
    }

    [Fact]
    public async Task TheStoppingEvent_StartsTheNotice_BeforeTheServicesStop()
    {
        var rig = new RestartRig(o => o.DrainWaitSeconds = 0);
        var session = rig.Connect("pc-casa", Restart);
        using var stopping = new CancellationTokenSource();
        var listener = new AgentTransportListener([new SilentTransport()], rig.Hub, new FakeLifetime(stopping.Token), NullLogger<AgentTransportListener>.Instance);
        await listener.StartAsync(TestContext.Current.CancellationToken);

        await stopping.CancelAsync();
        await WaitUntilAsync(() => session.Closes.Contains(AgentCloseReason.ServerRestart), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.ServerRestart);
        using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await listener.StopAsync(cancel.Token);
    }

    [Fact]
    public async Task TheStoppingEvent_StillDeliversTheNotice_WhenTheCloseIsSlow()
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var rig = new RestartRig(o => o.DrainWaitSeconds = 0);
        var session = rig.Connect("pc-casa", gate.Task, Restart);
        using var stopping = new CancellationTokenSource();
        var listener = new AgentTransportListener([new SilentTransport()], rig.Hub, new FakeLifetime(stopping.Token), NullLogger<AgentTransportListener>.Instance);
        await listener.StartAsync(TestContext.Current.CancellationToken);

        await stopping.CancelAsync();
        _ = Task.Run(async () => { await Task.Delay(300, TestContext.Current.CancellationToken); gate.SetResult(); }, TestContext.Current.CancellationToken);
        await WaitUntilAsync(() => session.Closes.Contains(AgentCloseReason.ServerRestart), TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        session.Closes.Should().Equal(AgentCloseReason.ServerRestart);
        using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await listener.StopAsync(cancel.Token);
    }

    private static async Task WaitUntilAsync(Func<bool> condition, TimeSpan timeout, CancellationToken cancellationToken)
    {
        var deadline = TimeProvider.System.GetUtcNow() + timeout;
        while (!condition())
        {
            if (TimeProvider.System.GetUtcNow() >= deadline)
            {
                throw new TimeoutException("Condition not met within timeout");
            }
            await Task.Delay(10, cancellationToken);
        }
    }

    [Fact]
    public void TheRestartCloseIs4411_WithTheReasonTheAgentRecognizes()
    {
        var (status, reason) = CloseCodes.For(AgentCloseReason.ServerRestart);

        ((int)status).Should().Be(4411);
        reason.Should().Be("server-restart");
        ((int)CloseCodes.For(AgentCloseReason.Shutdown).Status).Should().Be(1012, "o agente antigo segue recebendo o 1012");
    }

    private sealed class SilentTransport : IAgentTransport
    {
        public string Name => "silencioso";

        public async IAsyncEnumerable<IAgentSession> AcceptSessionsAsync([System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken cancellationToken)
        {
            await Task.Delay(Timeout.Infinite, cancellationToken);
            yield break;
        }
    }

    private sealed class FakeLifetime(CancellationToken stopping) : IHostApplicationLifetime
    {
        public CancellationToken ApplicationStarted => TestContext.Current.CancellationToken;

        public CancellationToken ApplicationStopping => stopping;

        public CancellationToken ApplicationStopped => TestContext.Current.CancellationToken;

        public void StopApplication()
        {
        }
    }
}
