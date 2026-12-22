using AwesomeAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Adapters;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Contracts.Pairing;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.Events;
using UniOver.Modules.Devices.Features.Presence;
using UniOver.Modules.Devices.Ports;
using UniOver.Modules.Devices.Tests.PresenceService;

namespace UniOver.Modules.Devices.Tests.Transport;

public sealed class AgentRevokedSessionCloserTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 22, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task TheEvent_ClosesTheLiveSession_AndRefusesAHandshakeValidatedBeforeIt()
    {
        var (connections, closer) = Rig();
        var session = new ScriptedSession("pc-casa");
        connections.Attach(session, Start);

        await closer.HandleAsync(new AgentRevoked(Guid.NewGuid(), Start, Guid.NewGuid(), "pc-casa"), CancellationToken.None);

        session.Closes.Should().Equal(AgentCloseReason.Revoked);
        connections.Invoking(c => c.Attach(new ScriptedSession("pc-casa"), Start))
            .Should().Throw<AgentSessionRevokedException>("o token foi validado antes da revogação e não vale mais");
    }

    [Fact]
    public async Task TheEventOfTheOldAgent_NeverTouchesTheAgentThatReplacedIt()
    {
        var (connections, closer) = Rig();
        var current = new ScriptedSession("pc-casa-2");
        connections.Attach(current, Start);

        await closer.HandleAsync(new AgentRevoked(Guid.NewGuid(), Start, Guid.NewGuid(), "pc-casa"), CancellationToken.None);

        current.Closes.Should().BeEmpty();
        connections.IsCurrent(current).Should().BeTrue();
    }

    private static (AgentConnections Connections, AgentRevokedSessionCloser Closer) Rig()
    {
        var time = new FakeTimeProvider(Start);
        var options = Options.Create(new DevicesTransportOptions());
        var connections = new AgentConnections(
            new InMemoryPresenceStore(time, options), new SseBroadcaster<PresenceUpdate>(new SseStreamOptions()), null, time, options);
        return (connections, new AgentRevokedSessionCloser(connections, NullLogger<AgentRevokedSessionCloser>.Instance));
    }
}
