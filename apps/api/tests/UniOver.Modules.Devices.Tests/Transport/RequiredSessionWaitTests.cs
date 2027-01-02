using System.Text.Json;
using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.RemoteCare;
using UniOver.Modules.Devices.Ports;

namespace UniOver.Modules.Devices.Tests.Transport;

/// <summary>
/// A message tied to one connection has nothing to wait for once that connection has ended: its id never comes back, so the
/// answer is "offline" at once. The clock of these tests never advances.
/// </summary>
public sealed class RequiredSessionWaitTests
{
    private const string Agent = "pc-casa";
    private static readonly JsonElement Empty = JsonDocument.Parse("{}").RootElement.Clone();

    private static AgentGateway Gateway(RestartRig rig) => new(
        rig.Connections, rig.Factory, rig.Correlator, rig.Options, rig.Time, NullLogger<AgentGateway>.Instance);

    private static OutboundMessage Tied(RestartRig rig, AgentDelivery delivery) =>
        new("tv.wake.v1", Empty, delivery) { RequiredSessionId = rig.Presence.Get(Agent)!.SessionId };

    private static void ShouldBeOfflineAlready(Task<UniOver.SharedKernel.Result> sending)
    {
        sending.IsCompleted.Should().BeTrue("the expected connection cannot come back: there is nothing to wait for");
        sending.Result.Error.Code.Should().Be(AgentErrors.OfflineCode);
    }

    [Theory]
    [InlineData(AgentDelivery.WaitForReconnect)]
    [InlineData(AgentDelivery.Immediate)]
    public async Task TheExpectedConnectionHasFallen_TheAnswerComesAtOnce(AgentDelivery delivery)
    {
        var rig = new RestartRig();
        var session = rig.Connect(Agent);
        var message = Tied(rig, delivery);
        rig.Connections.Detach(session, rig.Time.GetUtcNow());

        var sending = Gateway(rig).SendAsync(Agent, message, TestContext.Current.CancellationToken);
        var request = Gateway(rig).RequestAsync(Agent, message, TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();

        ShouldBeOfflineAlready(sending);
        request.IsCompleted.Should().BeTrue();
        (await request).Error.Code.Should().Be(AgentErrors.OfflineCode);
    }

    [Theory]
    [InlineData(AgentDelivery.WaitForReconnect)]
    [InlineData(AgentDelivery.Immediate)]
    public async Task TheExpectedConnectionFallsWhileSending_TheAnswerComesAtOnce(AgentDelivery delivery)
    {
        var rig = new RestartRig();
        var session = new FallingSession(Agent);
        rig.Connections.Attach(session, rig.Time.GetUtcNow());
        session.OnSend = () => rig.Connections.Detach(session, rig.Time.GetUtcNow());

        var sending = Gateway(rig).SendAsync(Agent, Tied(rig, delivery), TestContext.Current.CancellationToken);
        await RestartRig.SettleAsync();

        ShouldBeOfflineAlready(sending);
        session.Attempts.Should().Be(1);
    }

    [Theory]
    [InlineData(AgentDelivery.WaitForReconnect)]
    [InlineData(AgentDelivery.Immediate)]
    public async Task OnTheExpectedConnection_TheMessageLeavesOnce(AgentDelivery delivery)
    {
        var rig = new RestartRig();
        var session = rig.Connect(Agent);

        var result = await Gateway(rig).SendAsync(Agent, Tied(rig, delivery), TestContext.Current.CancellationToken);

        result.IsSuccess.Should().BeTrue();
        session.Sent.Should().ContainSingle();
    }

    [Fact]
    public async Task ACallerThatCancelled_StillSeesTheCancellation()
    {
        var rig = new RestartRig();
        var session = rig.Connect(Agent);
        var message = Tied(rig, AgentDelivery.WaitForReconnect);
        rig.Connections.Detach(session, rig.Time.GetUtcNow());

        var sending = Gateway(rig).SendAsync(Agent, message, new CancellationToken(canceled: true));

        await sending.Awaiting(task => task).Should().ThrowAsync<OperationCanceledException>();
    }

    /// <summary>A link whose send fails, after running what the test asks for.</summary>
    private sealed class FallingSession(string agentId) : IAgentSession
    {
        private readonly RecordingSession _session = new(agentId);

        public string AgentId => _session.AgentId;

        public Action? OnSend { get; set; }

        public int Attempts { get; private set; }

        public ValueTask<bool> SendAsync(ReadOnlyMemory<byte> envelope, CancellationToken cancellationToken)
        {
            Attempts++;
            OnSend?.Invoke();
            return ValueTask.FromResult(false);
        }

        public ValueTask<byte[]?> ReceiveAsync(CancellationToken cancellationToken) => _session.ReceiveAsync(cancellationToken);

        public Task CloseAsync(AgentCloseReason reason, CancellationToken cancellationToken) =>
            _session.CloseAsync(reason, cancellationToken);

        public ValueTask DisposeAsync() => _session.DisposeAsync();
    }
}
