using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.RemoteCare;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class ImmediateCommandWaitTests
{
    private static readonly JsonElement Empty = JsonDocument.Parse("{}").RootElement.Clone();

    private static OutboundMessage Live() => new("tv.wake.v1", Empty, AgentDelivery.Immediate);

    private static AgentGateway Gateway(RestartRig rig) => new(
        rig.Connections, rig.Factory, rig.Correlator, rig.Options, rig.Time, NullLogger<AgentGateway>.Instance);

    [Fact]
    public async Task ALiveCommandRightAfterADrop_WaitsAFewSecondsForTheAgentToComeBack()
    {
        var rig = new RestartRig();
        var gateway = Gateway(rig);
        var first = rig.Connect("pc-casa");
        rig.Connections.Detach(first, rig.Time.GetUtcNow());

        var sending = gateway.SendAsync("pc-casa", Live(), TestContext.Current.CancellationToken);
        rig.Time.Advance(TimeSpan.FromSeconds(1));
        await RestartRig.SettleAsync();
        sending.IsCompleted.Should().BeFalse("a troca de instância leva menos que isto: o comando espera, não falha");

        var second = new RecordingSession("pc-casa");
        rig.Connections.Attach(second, rig.Time.GetUtcNow());
        (await sending.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)).IsSuccess.Should().BeTrue();
        second.Sent.Should().ContainSingle();
    }

    [Fact]
    public async Task ALiveCommandFailsAsOfflineOnlyAfterTheShortWait()
    {
        var rig = new RestartRig();
        var gateway = Gateway(rig);
        var first = rig.Connect("pc-casa");
        rig.Connections.Detach(first, rig.Time.GetUtcNow());

        var sending = gateway.SendAsync("pc-casa", Live(), TestContext.Current.CancellationToken);
        rig.Time.Advance(TimeSpan.FromSeconds(4));
        await RestartRig.SettleAsync();
        sending.IsCompleted.Should().BeFalse();
        rig.Time.Advance(TimeSpan.FromSeconds(2));

        var result = await sending.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        result.IsFailure.Should().BeTrue();
        result.Error.Code.Should().Be(AgentErrors.OfflineCode);
    }

    [Fact]
    public async Task ALiveCommandToAnAgentThatWasAlreadyOffline_FailsAtOnce()
    {
        var rig = new RestartRig();
        rig.Time.Advance(rig.Options.Value.StartWindow);
        var gateway = Gateway(rig);

        var result = await gateway.SendAsync("pc-casa", Live(), TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        result.IsFailure.Should().BeTrue("não estava na graça: nada a esperar");
    }

    [Fact]
    public async Task ZeroWait_KeepsTheOldBehavior_TheLiveCommandFailsAtOnce()
    {
        var rig = new RestartRig(o => o.ImmediateReconnectWaitSeconds = 0);
        var gateway = Gateway(rig);
        var first = rig.Connect("pc-casa");
        rig.Connections.Detach(first, rig.Time.GetUtcNow());

        var result = await gateway.SendAsync("pc-casa", Live(), TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        result.IsFailure.Should().BeTrue();
    }
}
