using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests;

public sealed class PcLidTests
{
    [Fact]
    public async Task TheMessageHandler_DeliversTheStateToTheWaitingRequest()
    {
        var inbox = new PcLidInbox();
        var handler = new PcLidMessageHandler(inbox);
        var request = Guid.CreateVersion7();
        using var pending = inbox.Expect(request);

        await handler.HandleAsync(Answer(request), CancellationToken.None);

        handler.HandledTypes.Should().Equal(AgentMessageTypes.PcPowerLidStateV1);
        inbox.Take("pc-casa", request).Should().Be(
            new PcLidState("shutdown", "hibernate", new DateTimeOffset(2026, 11, 14, 14, 0, 0, TimeSpan.Zero)));
    }

    [Fact]
    public async Task TheMessageHandler_DropsAnAnswerWithoutTheOriginalRequest()
    {
        var inbox = new PcLidInbox();
        var request = Guid.CreateVersion7();
        using var pending = inbox.Expect(request);

        await new PcLidMessageHandler(inbox).HandleAsync(Answer(correlationId: null), CancellationToken.None);

        inbox.Take("pc-casa", request).Should().BeNull();
        inbox.Count.Should().Be(1);
    }

    [Fact]
    public void AnAnswerAfterTheRequestEnded_IsDiscarded()
    {
        var inbox = new PcLidInbox();
        var request = Guid.CreateVersion7();
        inbox.Expect(request).Dispose();

        inbox.Set("pc-casa", request, new PcLidState("sleep", "sleep", DateTimeOffset.UnixEpoch));

        inbox.Take("pc-casa", request).Should().BeNull();
        inbox.Count.Should().Be(0);
    }

    [Fact]
    public void TwoUnknownChoices_AreBothReported() =>
        PcLidValidator.Change(new PcLidRequest("shutdown", "screen_off")).Keys.Should().BeEquivalentTo("ac", "dc");

    private static InboundMessage Answer(Guid? correlationId) => new(
        "pc-casa",
        Guid.CreateVersion7(),
        AgentMessageTypes.PcPowerLidStateV1,
        correlationId,
        DateTimeOffset.UtcNow,
        JsonSerializer.Deserialize<JsonElement>("""{"ac":"shutdown","dc":"hibernate","at":"2026-11-14T14:00:00Z"}"""));
}
