using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Ports;
using static UniOver.Modules.Devices.Tests.Transport.AgentHubHandoverKit;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed partial class AgentHubHandoverTests
{
    // ---- candidata à passagem: fora do roteamento até o hello válido ----

    [Fact]
    public async Task ACandidate_IsNotRoutable_AndDoesNotCloseTheOld_UntilItsHelloArrives()
    {
        var rig = new Rig();
        var (old, _, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        // Comandos continuam indo para a antiga, que segue a atual e aberta.
        rig.Connections.IsCurrent(old).Should().BeTrue();
        rig.Connections.IsCurrent(fresh).Should().BeFalse();
        rig.Connections.TryGet(Slug, out var routed).Should().BeTrue();
        routed.Should().BeSameAs(old);
        old.Closed.Should().BeEmpty();

        await Finish(freshRun, fresh);
    }

    [Fact]
    public async Task ACandidate_WithAPlainHello_IsDropped_AndTheOldStaysCurrent()
    {
        // Quem se apresenta como candidata só vale com handover true e instanceId: um hello comum não a promove nem fecha a antiga.
        // Uma conexão comum conecta SEM o cabeçalho.
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(Hello(handover: null));
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().Equal(AgentCloseReason.PolicyViolation);
        fresh.Sent.Should().BeEmpty("nenhuma confirmação para quem não foi promovida");
        old.Closed.Should().BeEmpty();
        rig.Connections.IsCurrent(old).Should().BeTrue();
        rig.Connections.IsCurrent(fresh).Should().BeFalse();

        await Finish(oldRun, old);
    }

    [Fact]
    public async Task ACandidate_WithHandoverFalse_IsDropped_AndTheOldStaysCurrent()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(Hello(handover: false));
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().Equal(AgentCloseReason.PolicyViolation);
        old.Closed.Should().BeEmpty();
        rig.Connections.IsCurrent(old).Should().BeTrue();

        await Finish(oldRun, old);
    }

    [Fact]
    public async Task ACandidate_ThatEndsBeforeItsHello_LeavesTheOldCurrent_WithoutAnyClosing()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        await Finish(freshRun, fresh);

        oldRun.IsCompleted.Should().BeFalse();
        old.Closed.Should().BeEmpty("a antiga nunca sai por causa de uma candidata que não deu certo");
        rig.Connections.IsCurrent(old).Should().BeTrue();
        rig.Connected.Should().BeTrue();
        rig.Connections.IsInGrace(Slug).Should().BeFalse();
        rig.Connections.TryGet(Slug, out var routed).Should().BeTrue();
        routed.Should().BeSameAs(old);

        await Finish(oldRun, old);
    }

    [Fact]
    public async Task ACandidate_ThatSendsNothingInTime_IsDropped_AndTheOldStaysCurrent()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        rig.Time.Advance(HelloWait);
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().BeEmpty("fechada em silêncio, sem motivo de política");
        old.Closed.Should().BeEmpty();
        rig.Connections.IsCurrent(old).Should().BeTrue();
        oldRun.IsCompleted.Should().BeFalse();

        await Finish(oldRun, old);
    }

    [Fact]
    public async Task ACandidate_WhoseFirstFrameIsNotAHello_IsDropped_AndTheOldStaysCurrent()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(KeepAlive());
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().Equal(AgentCloseReason.PolicyViolation);
        old.Closed.Should().BeEmpty();
        rig.Connections.IsCurrent(old).Should().BeTrue();

        await Finish(oldRun, old);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("nao-e-uuid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public async Task ACandidate_WithHandoverTrueButWithoutAValidInstanceId_IsDropped_AndTheOldStaysCurrent(string? instanceId)
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(HandoverHello(instanceId));
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().Equal(AgentCloseReason.PolicyViolation);
        old.Closed.Should().BeEmpty();
        rig.Connections.IsCurrent(old).Should().BeTrue();
        rig.Connections.IsCurrent(fresh).Should().BeFalse();

        await Finish(oldRun, old);
    }

    [Fact]
    public async Task AFrameFromTheOld_WhileACandidateWaits_IsHandledNormally()
    {
        var rig = new Rig();
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        old.Push(KeepAlive());
        await Task.Delay(100, TestContext.Current.CancellationToken);

        old.Closed.Should().BeEmpty();
        rig.Connections.IsCurrent(old).Should().BeTrue();

        await Finish(freshRun, fresh);
        await Finish(oldRun, old);
    }

    [Fact]
    public async Task ACandidate_WithAHandoverHello_IsRejected_WhenTheFeatureIsDisabled()
    {
        var rig = new Rig(handoverEnabled: false);
        var (old, oldRun, fresh, freshRun) = await ConnectAsync(rig, candidate: true);

        fresh.Push(Hello(handover: true));
        await freshRun.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        fresh.Closed.Should().Equal(AgentCloseReason.PolicyViolation);
        old.Closed.Should().BeEmpty("a opção desligada não pode tirar a antiga do lugar");
        rig.Connections.IsCurrent(old).Should().BeTrue();
        rig.Connections.IsCurrent(fresh).Should().BeFalse();

        await Finish(oldRun, old);
    }
}
