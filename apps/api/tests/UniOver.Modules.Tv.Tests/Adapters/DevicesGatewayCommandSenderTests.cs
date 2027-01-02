using System.Text.Json;
using AwesomeAssertions;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Ports;
using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Tests.Adapters;

public sealed class DevicesGatewayCommandSenderTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ARequest_KeepsTheConnectionItIsTiedTo(bool tied)
    {
        var gateway = new RecordingGateway();
        Guid? session = tied ? Guid.NewGuid() : null;
        var message = new TvMessage("tv.access.put.v1", JsonSerializer.SerializeToElement(new { })) { RequiredSessionId = session };

        await new DevicesGatewayCommandSender(gateway, TimeProvider.System)
            .RequestAsync("pc-casa", message, TimeSpan.FromSeconds(1), TestContext.Current.CancellationToken);

        gateway.Sent.Should().ContainSingle().Which.RequiredSessionId.Should().Be(session, "otherwise it could go out on another connection");
    }

    [Theory]
    [InlineData("0192f1e47b3a7c2e", "command.once.v1")]
    [InlineData(null, null)]
    public async Task ARequest_CarriesTheIdOfTheTouch_OnlyForAnAgentThatDoesItOnce(string? operation, string? capability)
    {
        var gateway = new RecordingGateway();
        var message = new TvMessage("tv.key.v2", JsonSerializer.SerializeToElement(new { key = "OK" })) { OperationId = operation };

        await new DevicesGatewayCommandSender(gateway, TimeProvider.System)
            .RequestAsync("pc-casa", message, TimeSpan.FromSeconds(1), TestContext.Current.CancellationToken);

        var sent = gateway.Sent.Should().ContainSingle().Subject;
        (sent.OperationId, sent.OperationCapability).Should().Be((operation, capability));
    }

    private sealed class RecordingGateway : IAgentGateway
    {
        public List<OutboundMessage> Sent { get; } = [];

        public Task<Result> SendAsync(string agentId, OutboundMessage message, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<Result<AgentReply>> RequestAsync(
            string agentId, OutboundMessage message, TimeSpan timeout, CancellationToken cancellationToken = default)
        {
            Sent.Add(message);
            return Task.FromResult(Result.Success(new AgentReply(Guid.NewGuid(), true, null)));
        }
    }
}
