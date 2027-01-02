using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;
using static UniOver.Modules.Devices.Tests.Transport.AgentHubHandoverKit;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed partial class AgentHubHandoverTests
{
    // ---- conexão comum (reconexão, inclusive depois de um 4411): substitui na hora, como sempre ----

    [Fact]
    public async Task APlainNewConnection_ReplacesTheOldAtOnce_WithReplaced()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: false);

        // Sem esperar nenhum quadro: a nova já é a atual e a antiga já saiu (espera 60 s antes de voltar).
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        old.Closed.Should().Equal(AgentCloseReason.Replaced);
        rig.Connections.IsCurrent(fresh).Should().BeTrue();
        rig.Connections.TryGet(Slug, out var routed).Should().BeTrue();
        routed.Should().BeSameAs(fresh);

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task AFrameFromTheReplacedOld_IsDiscarded_AndDoesNotCloseItByPolicy()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: false, oldCompletesOnClose: false);

        old.Push(KeepAlive());
        old.Push(Hello(handover: null));
        await Task.Delay(100, TestContext.Current.CancellationToken);

        old.Closed.Should().Equal([AgentCloseReason.Replaced], "quadro da sessão substituída é descartado, não vira fechamento 1008");
        rig.Connections.IsCurrent(fresh).Should().BeTrue("o hello da antiga não toma a vaga de volta");

        await Finish(freshRun, fresh);
        await Finish(oldRun, old);
    }

    [Fact]
    public async Task AResultFromAReplacedOld_IsStillDiscarded()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: false, oldCompletesOnClose: false);
        var commandId = Guid.CreateVersion7();
        using var pending = rig.Correlator.Expect(Slug, commandId);
        pending.TryBeginSend(old).Should().BeTrue();

        old.Push(CommandResult(commandId));
        await Task.Delay(100, TestContext.Current.CancellationToken);

        pending.Reply.IsCompleted.Should().BeFalse("só a sessão que saiu por passagem entrega resposta depois de sair");

        await Finish(freshRun, fresh);
        await Finish(oldRun, old);
    }

    [Fact]
    public async Task APlainConnection_NeverGetsTheConfirmation()
    {
        var rig = new Rig();
        var (_, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: false);
        await oldRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Push(Hello(handover: null));
        await Task.Delay(100, TestContext.Current.CancellationToken);

        fresh.Sent.Should().NotContain(json => json.Contains("agent.handover.accepted.v1", StringComparison.Ordinal));

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task AFrameFromARevokedSession_StillClosesItByPolicy()
    {
        var rig = new Rig();
        var session = new ScriptedSession(completeOnClose: false);
        var run = rig.Run(session);
        await WaitUntil(() => rig.Connections.IsCurrent(session), "a sessão ser a atual");

        await rig.Connections.CloseAsync(Slug, AgentCloseReason.Revoked, CancellationToken.None);
        session.Push(KeepAlive());
        await run.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        session.Closed.Should().Equal(AgentCloseReason.Revoked, AgentCloseReason.PolicyViolation);
    }
}
