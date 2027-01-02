using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// A troca de instância sem queda: a que sai avisa os agentes e não toma a mudança deles por queda; a que entra espera um pouco
/// o agente que ainda está vindo antes de dizer que ele está fora do ar.
/// </summary>
public sealed class ServerSwapTests
{
    private const string Pc = "pc-casa";
    private const string Swap = "transport.swap.v1";
    private const string Restart = "transport.restart.v1";
    private const string KeepAlive = "transport.keepalive.v1";
    private static readonly JsonElement Empty = JsonDocument.Parse("{}").RootElement.Clone();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static OutboundMessage Live() => new("tv.wake.v1", Empty, AgentDelivery.Immediate);

    private static AgentGateway Gateway(RestartRig rig) => new(
        rig.Connections, rig.Factory, rig.Correlator, rig.Options, rig.Time, NullLogger<AgentGateway>.Instance);

    private sealed class Elsewhere(bool moved) : INewerConnections
    {
        public DateTimeOffset? AskedSince { get; private set; }

        public Task<bool> HasNewerThanAsync(string agentId, DateTimeOffset since, CancellationToken cancellationToken)
        {
            AskedSince = since;
            return Task.FromResult(moved);
        }
    }

    /// <summary>What the shared database tells the server that leaves: the connections of the next one.</summary>
    private sealed class AgentsOf(RestartRig next) : INewerConnections
    {
        public Task<bool> HasNewerThanAsync(string agentId, DateTimeOffset since, CancellationToken cancellationToken) =>
            Task.FromResult(next.Presence.Get(agentId)?.ConnectedSince > since);
    }

    /// <summary>Lets the fake time pass in small steps, as the waits of the shutdown look again from time to time.</summary>
    private static async Task PassAsync(RestartRig rig, TimeSpan span)
    {
        var step = TimeSpan.FromMilliseconds(100);
        for (var passed = TimeSpan.Zero; passed < span; passed += step)
        {
            await RestartRig.SettleAsync();
            rig.Time.Advance(step);
        }

        await RestartRig.SettleAsync();
    }

    [Fact]
    public async Task OnlyAgentsThatDeclaredTheSwapAreTold_WithTheIdOfThisServer_AndNobodyIsClosed()
    {
        var rig = new RestartRig();
        var modern = rig.Connect("pc-novo", Swap);
        var old = rig.Connect("pc-velho", "transport.restart.v1");

        (await rig.Hub.NotifySwapAsync(Ct)).Should().Be(1);

        var notice = JsonDocument.Parse(modern.Sent.Should().ContainSingle().Subject).RootElement;
        notice.GetProperty("type").GetString().Should().Be("api.restart.v1");
        notice.GetProperty("body").GetProperty("serverInstance").GetString().Should().Be(rig.Hub.InstanceId);
        old.Sent.Should().BeEmpty("quem não declarou a troca não conhece o aviso");
        modern.Closes.Concat(old.Closes).Should().BeEmpty();
        new RestartRig().Hub.InstanceId.Should().NotBe(rig.Hub.InstanceId);
    }

    [Fact]
    public async Task AShutdown_TellsTheAgentThatDeclaresTheSwap_AndClosesItOnlyAfterItReachedTheNewServer()
    {
        var next = new RestartRig();
        var old = new RestartRig(newer: new AgentsOf(next));
        var link = old.Connect(Pc, Swap, Restart);

        var stopping = old.Hub.NotifyServerRestartAsync(Ct);
        await PassAsync(old, TimeSpan.FromSeconds(1));

        var notice = JsonDocument.Parse(link.Sent.Should().ContainSingle().Subject).RootElement;
        notice.GetProperty("type").GetString().Should().Be("api.restart.v1");
        notice.GetProperty("body").GetProperty("serverInstance").GetString().Should().Be(old.Hub.InstanceId);
        link.Closes.Should().BeEmpty("the agent has not reached the new server yet");

        next.Time.Advance(TimeSpan.FromSeconds(1));
        next.Connect(Pc, Swap, Restart);
        await PassAsync(old, TimeSpan.FromMilliseconds(500));

        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Fact]
    public async Task AShutdown_ClosesTheAgentThatNeverMoved_WhenTheSwapWaitEnds()
    {
        var rig = new RestartRig(o => o.SwapWaitSeconds = 2, new Elsewhere(moved: false));
        var link = rig.Connect(Pc, Swap, Restart);

        var stopping = rig.Hub.NotifyServerRestartAsync(Ct);
        await PassAsync(rig, TimeSpan.FromSeconds(1.5));
        link.Closes.Should().BeEmpty();
        await PassAsync(rig, TimeSpan.FromSeconds(1));

        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Fact]
    public async Task AShutdown_DoesNotHoldTheAgentWithoutTheSwap_WhileAnotherOneMoves()
    {
        var rig = new RestartRig(newer: new Elsewhere(moved: false));
        var moving = rig.Connect("pc-novo", Swap, Restart);
        var old = rig.Connect("pc-velho", Restart);

        var stopping = rig.Hub.NotifyServerRestartAsync(Ct);
        await RestartRig.SettleAsync();

        old.Closes.Should().Equal(AgentCloseReason.ServerRestart);
        old.Sent.Should().BeEmpty();
        moving.Closes.Should().BeEmpty();
        await PassAsync(rig, rig.Options.Value.SwapWait + TimeSpan.FromSeconds(1));
        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
    }

    [Fact]
    public async Task ZeroSwapWait_KeepsTheShutdownWithoutTheNotice()
    {
        var rig = new RestartRig(o => o.SwapWaitSeconds = 0, new Elsewhere(moved: false));
        var link = rig.Connect(Pc, Swap, Restart);

        await rig.Hub.NotifyServerRestartAsync(Ct).WaitAsync(TimeSpan.FromSeconds(5), Ct);

        link.Sent.Should().BeEmpty();
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    private static Guid LastCommandOn(RecordingSession link) =>
        JsonDocument.Parse(link.Sent[^1]).RootElement.GetProperty("id").GetGuid();

    [Fact]
    public async Task ACommandAcceptedWhileTheAgentMoves_GetsItsReply_BeforeTheOldLinkCloses()
    {
        var next = new RestartRig();
        var old = new RestartRig(newer: new AgentsOf(next));
        var link = old.Connect(Pc, Swap, Restart);
        var stopping = old.Hub.NotifyServerRestartAsync(Ct);
        await PassAsync(old, TimeSpan.FromSeconds(1));

        var request = Gateway(old).RequestAsync(Pc, Live(), TimeSpan.FromSeconds(30), Ct);
        await RestartRig.SettleAsync();
        link.Sent.Should().HaveCount(2, "the agent is still only here: the notice and the command");
        next.Time.Advance(TimeSpan.FromSeconds(1));
        next.Connect(Pc, Swap, Restart);
        await PassAsync(old, TimeSpan.FromSeconds(1));

        link.Closes.Should().BeEmpty("the reply only comes through the link that took the command");
        var commandId = LastCommandOn(link);
        old.Correlator.TryComplete(Pc, commandId, new AgentReply(commandId, true, null)).Should().BeTrue();
        await PassAsync(old, TimeSpan.FromMilliseconds(200));

        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        (await request.WaitAsync(TimeSpan.FromSeconds(5), Ct)).IsSuccess.Should().BeTrue();
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Fact]
    public async Task AnAgentThatNeverMoved_StillTakesCommands_WhileTheLastRepliesAreAwaited()
    {
        var rig = new RestartRig(newer: new Elsewhere(moved: false));
        var link = rig.Connect(Pc, Swap, Restart);
        var gateway = Gateway(rig);
        var stopping = rig.Hub.NotifyServerRestartAsync(Ct);
        await PassAsync(rig, rig.Options.Value.SwapWait - TimeSpan.FromMilliseconds(500));
        var first = gateway.RequestAsync(Pc, Live(), TimeSpan.FromSeconds(30), Ct);
        await PassAsync(rig, TimeSpan.FromSeconds(1));
        link.Closes.Should().BeEmpty("a command accepted during the wait is still running");
        var firstId = LastCommandOn(link);

        var second = gateway.RequestAsync(Pc, Live(), TimeSpan.FromSeconds(30), Ct);
        await RestartRig.SettleAsync();
        var secondId = LastCommandOn(link);
        secondId.Should().NotBe(firstId, "the agent is only here, so the command goes to it");
        rig.Correlator.TryComplete(Pc, firstId, new AgentReply(firstId, true, null)).Should().BeTrue();
        await PassAsync(rig, TimeSpan.FromMilliseconds(300));
        link.Closes.Should().BeEmpty();
        rig.Correlator.TryComplete(Pc, secondId, new AgentReply(secondId, true, null)).Should().BeTrue();
        await PassAsync(rig, TimeSpan.FromMilliseconds(300));

        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        (await first).IsSuccess.Should().BeTrue();
        (await second).IsSuccess.Should().BeTrue();
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Theory]
    [InlineData(Swap, Restart)]
    [InlineData(Restart)]
    public async Task ACommandThatArrivesAtTheClose_IsRefused_AndNeverReachesTheAgent(params string[] capabilities)
    {
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var rig = new RestartRig(newer: new Elsewhere(moved: true));
        var link = rig.Connect(Pc, gate.Task, capabilities);
        var stopping = rig.Hub.NotifyServerRestartAsync(Ct);
        await PassAsync(rig, TimeSpan.FromMilliseconds(500));
        var before = link.Sent.Count;

        var request = Gateway(rig).RequestAsync(Pc, Live(), TimeSpan.FromSeconds(30), Ct);
        await RestartRig.SettleAsync();

        link.Sent.Should().HaveCount(before, "the link is closing: the command would run and its reply would be lost");
        (await request.WaitAsync(TimeSpan.FromSeconds(5), Ct)).Error.Code.Should().Be(AgentErrors.OfflineCode);
        gate.SetResult();
        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ACommandThatNeverAnswers_DoesNotHoldTheStop_BeyondTheSwapAndTheDrainWaits(bool moved)
    {
        var rig = new RestartRig(newer: new Elsewhere(moved));
        var link = rig.Connect(Pc, Swap, Restart);
        var request = Gateway(rig).RequestAsync(Pc, Live(), TimeSpan.FromMinutes(1), Ct);
        await RestartRig.SettleAsync();

        var stopping = rig.Hub.NotifyServerRestartAsync(Ct);
        await PassAsync(rig, rig.Options.Value.SwapWait + rig.Options.Value.DrainWait + TimeSpan.FromMilliseconds(200));

        await stopping.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        link.Closes.Should().Equal(AgentCloseReason.ServerRestart);
        rig.Correlator.FailAll(Pc);
        (await request.WaitAsync(TimeSpan.FromSeconds(5), Ct)).IsFailure.Should().BeTrue();
    }

    [Fact]
    public async Task AfterTheNotice_TheSilentOldLinkIsNotUnresponsive_UntilTheNextHello()
    {
        var rig = new RestartRig();
        rig.Connect(Pc, Swap, KeepAlive);
        rig.Health.Watch(Pc, declaresKeepAlive: true);

        await rig.Hub.NotifySwapAsync(Ct);
        rig.Time.Advance(TimeSpan.FromMinutes(1));
        rig.Health.IsUnresponsive(Pc).Should().BeFalse("o agente fala pela conexão nova: o silêncio desta é o esperado");

        rig.Health.Watch(Pc, declaresKeepAlive: true);
        rig.Time.Advance(TimeSpan.FromMinutes(1));
        rig.Health.IsUnresponsive(Pc).Should().BeTrue("o hello seguinte volta a medir quem ficou");
    }

    [Fact]
    public async Task ACommandInFlight_EndsOnceOnTheLinkThatBroughtIt_AfterTheNotice()
    {
        var rig = new RestartRig();
        var link = rig.Connect(Pc, Swap);
        var request = Gateway(rig).RequestAsync(Pc, Live(), TimeSpan.FromSeconds(30), Ct);
        await RestartRig.SettleAsync();
        var commandId = JsonDocument.Parse(link.Sent.Single()).RootElement.GetProperty("id").GetGuid();

        await rig.Hub.NotifySwapAsync(Ct);

        rig.Connections.IsCurrent(link).Should().BeTrue();
        rig.Correlator.TryComplete(Pc, commandId, new AgentReply(commandId, true, null)).Should().BeTrue();
        (await request.WaitAsync(TimeSpan.FromSeconds(5), Ct)).IsSuccess.Should().BeTrue();
        rig.Correlator.TryComplete(Pc, commandId, new AgentReply(commandId, true, null)).Should().BeFalse();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void TheEndOfTheOldLink_IsADropOnlyWhenTheAgentHasNoNewerConnection(bool moved)
    {
        var elsewhere = new Elsewhere(moved);
        var rig = new RestartRig(newer: elsewhere);
        var link = rig.Connect(Pc, Swap);
        using var stream = rig.Events.Subscribe("dono");

        rig.Time.Advance(TimeSpan.FromMinutes(5));
        rig.Connections.Detach(link, rig.Time.GetUtcNow());
        rig.Time.Advance(rig.Options.Value.PresenceGrace + TimeSpan.FromSeconds(1));

        rig.Presence.Get(Pc)!.Connected.Should().Be(moved);
        stream.Reader.TryRead(out _).Should().Be(!moved, "só a queda de verdade vai à tela");
        rig.Connections.IsInGrace(Pc).Should().BeFalse();
        elsewhere.AskedSince.Should().Be(RestartRig.Start, "compara com a abertura da conexão que caiu");
    }

    [Fact]
    public async Task InTheFirstSecondsOfTheServer_ALiveCommandWaitsForTheAgentThatIsStillComing()
    {
        var rig = new RestartRig();
        var sending = Gateway(rig).SendAsync(Pc, Live(), Ct);
        rig.Time.Advance(TimeSpan.FromSeconds(2));
        await RestartRig.SettleAsync();
        sending.IsCompleted.Should().BeFalse();

        var link = rig.Connect(Pc);

        (await sending.WaitAsync(TimeSpan.FromSeconds(5), Ct)).IsSuccess.Should().BeTrue();
        link.Sent.Should().ContainSingle();
    }

    [Fact]
    public async Task TheStartWaitEnds_AndDoesNotApplyLaterNorToWhoAlreadySpokeHere()
    {
        var rig = new RestartRig(o => o.PresenceGraceSeconds = 0);
        var gateway = Gateway(rig);
        var missing = gateway.SendAsync(Pc, Live(), Ct);
        rig.Time.Advance(rig.Options.Value.StartWait);
        (await missing.WaitAsync(TimeSpan.FromSeconds(5), Ct)).Error.Code.Should().Be(AgentErrors.OfflineCode);

        rig.Connections.Detach(rig.Connect("pc-caiu"), rig.Time.GetUtcNow());
        rig.Connections.StartWaitFor("pc-caiu").Should().Be(TimeSpan.Zero, "já falou aqui: a queda dele é queda");
        rig.Connections.StartWaitFor(Pc).Should().Be(rig.Options.Value.StartWait);
        rig.Time.Advance(rig.Options.Value.StartWindow);
        rig.Connections.StartWaitFor(Pc).Should().Be(TimeSpan.Zero);
    }

    [Fact]
    public async Task InTheFirstSecondsOfTheServer_ThePcOfTheRequestIsWaitedFor_UntilItsHello()
    {
        var rig = new RestartRig();
        var user = Guid.NewGuid();
        var cache = new PcTargetCache(rig.Time);
        cache.Set(user, [new PcAgentRow(Guid.NewGuid(), Pc, user, RestartRig.Start)]);
        var resolver = new PcAgentResolver(null!, rig.Presence, cache, rig.Connections);

        var resolving = resolver.ResolveAsync(user, Ct);
        await RestartRig.SettleAsync();
        resolving.IsCompleted.Should().BeFalse();
        rig.Connect(Pc, PcMessages.Capability);
        rig.Time.Advance(TimeSpan.FromMilliseconds(200));

        (await resolving.WaitAsync(TimeSpan.FromSeconds(5), Ct))!.Connected.Should().BeTrue();
    }

    [Theory]
    [InlineData(-1, 3)]
    [InlineData(601, 3)]
    [InlineData(10, -1)]
    [InlineData(10, 61)]
    public void StartValuesThatWouldHoldCommandsForTooLong_AreRefused(int window, int wait)
    {
        DevicesTransportOptions.IsValid(new DevicesTransportOptions()).Should().BeTrue();
        DevicesTransportOptions.IsValid(new DevicesTransportOptions { StartWindowSeconds = window, StartWaitSeconds = wait }).Should().BeFalse();
    }

    [Theory]
    [InlineData(-1, false)]
    [InlineData(0, true)]
    [InlineData(61, false)]
    public void ASwapWaitThatWouldHoldTheShutdown_IsRefused(int seconds, bool valid) =>
        DevicesTransportOptions.IsValid(new DevicesTransportOptions { SwapWaitSeconds = seconds }).Should().Be(valid);
}
