using AwesomeAssertions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.PresenceService;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Tests.PresenceService;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class RevokedAgentCloserTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 22, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(10);

    [Fact]
    public async Task AMainChannelThatNeverCloses_DoesNotHoldThePresence_NorTheCallerPastTheLimit()
    {
        var time = new FakeTimeProvider(Start);
        var options = new DevicesTransportOptions { RevokedCloseWaitSeconds = 3 };
        var main = new HangingCloser();
        var logger = new CapturingLogger<RevokedAgentCloser>();
        var states = new PresenceServiceStates();
        var presence = new ScriptedSession("pc-casa");
        using var admission = states.BeginAdmission();
        states.TryAttach(presence, admission, out _).Should().BeTrue();
        var closer = new RevokedAgentCloser(main, states, time, Options.Create(options), logger);

        var closing = closer.CloseAsync("pc-casa");

        presence.Closes.Should().Equal(AgentCloseReason.Revoked);
        time.Advance(TimeSpan.FromSeconds(2));
        closing.IsCompleted.Should().BeFalse();
        main.Token.IsCancellationRequested.Should().BeFalse();

        time.Advance(TimeSpan.FromSeconds(1));
        await closing.WaitAsync(Patience, TestContext.Current.CancellationToken);

        main.Token.IsCancellationRequested.Should().BeTrue("o fechamento preso também é cancelado");
        logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Warning)
            .Which.Message.Should().Contain("main").And.Contain("pc-casa");
    }

    /// <summary>Um fechamento que não termina e ignora o cancelamento.</summary>
    private sealed class HangingCloser : IAgentSessionCloser
    {
        public CancellationToken Token { get; private set; }

        public Task CloseAsync(string agentId, AgentCloseReason reason, CancellationToken cancellationToken)
        {
            Token = cancellationToken;
            return new TaskCompletionSource().Task;
        }
    }
}
