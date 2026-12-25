using System.Text;
using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Domain;
using UniOver.Modules.Devices.Features.Agents;
using UniOver.Modules.Devices.Features.GetModuleInfo;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcLidUnitTests
{
    private static readonly AgentEnvelopeValidator Validator = new();
    private static readonly PcLidState State = new("nothing", "sleep", DateTimeOffset.UnixEpoch);

    [Theory]
    [InlineData(null, null, "{}")]
    [InlineData("nothing", null, "{\"ac\":\"nothing\"}")]
    [InlineData(null, "sleep", "{\"dc\":\"sleep\"}")]
    [InlineData("hibernate", "nothing", "{\"ac\":\"hibernate\",\"dc\":\"nothing\"}")]
    public void TheMessage_CarriesOnlyTheChosenSides_AndFitsTheContract(string? ac, string? dc, string body)
    {
        var message = PcMessages.Lid(ac, dc);

        message.Type.Should().Be("pc.power.lid.v1");
        message.Body.GetRawText().Should().Be(body);
        message.Delivery.Should().Be(AgentDelivery.Immediate);
        message.RequestId.Should().NotBeNull();
        var envelope = JsonSerializer.Serialize(new
        {
            v = 1,
            id = message.RequestId,
            type = message.Type,
            source = "api",
            target = "agent:pc-casa",
            ts = "2026-11-14T14:00:00Z",
            correlationId = (Guid?)null,
            body = message.Body,
        });
        Validator.Validate(Encoding.UTF8.GetBytes(envelope)).IsSuccess.Should().BeTrue();
    }

    [Theory]
    [InlineData("nothing", null)]
    [InlineData(null, "hibernate")]
    [InlineData("sleep", "sleep")]
    public void AChoiceOfOneOrBothSides_IsAccepted(string? ac, string? dc) =>
        PcLidValidator.Change(new PcLidRequest(ac, dc)).Should().BeEmpty();

    [Theory]
    [InlineData(null, null, "ac")]
    [InlineData("shutdown", null, "ac")]
    [InlineData("screen_off", "sleep", "ac")]
    [InlineData("sleep", "SLEEP", "dc")]
    [InlineData(null, "", "dc")]
    public void AnUnknownOrMissingChoice_IsRefused(string? ac, string? dc, string field) =>
        PcLidValidator.Change(new PcLidRequest(ac, dc)).Keys.Should().Equal(field);

    [Fact]
    public void ARequestWithoutABody_IsRefused() => PcLidValidator.Change(null).Should().NotBeEmpty();

    [Fact]
    public void TheApi_ListsTheCapability_AndEachMessageGoesInItsOwnDirection()
    {
        GetModuleInfoHandler.AgentFeatures.Should().Contain(PcMessages.LidCapability);
        AgentMessageDirections.ToAgent.Should().Contain("pc.power.lid.v1").And.NotContain("pc.power.lid.state.v1");
        AgentMessageDirections.FromAgent.Should().Contain("pc.power.lid.state.v1").And.NotContain("pc.power.lid.v1");
    }

    [Fact]
    public void TheAnswer_ReachesOnlyTheRequestAndTheAgentItCameFrom_AndIsForgotten()
    {
        var inbox = new PcLidInbox();
        var request = Guid.CreateVersion7();
        inbox.Set("pc-casa", request, State);
        inbox.Take("pc-casa", request).Should().BeNull("ninguém esperava");

        using (inbox.Expect(request))
        {
            inbox.Take("pc-casa", request).Should().BeNull("nada chegou ainda");
            inbox.Set("pc-casa", Guid.CreateVersion7(), State);
            inbox.Take("pc-casa", request).Should().BeNull("era de outro pedido");
            inbox.Set("pc-casa", request, State);
            inbox.Take("pc-outro", request).Should().BeNull("é de outro PC");
            inbox.Take("pc-casa", request).Should().Be(State);
        }

        inbox.Count.Should().Be(0);
    }

    [Fact]
    public void AFailedChange_HasItsOwnLineInTheTrail()
    {
        PairingEvents.PcFailureOf(PairingEvents.PcLidChanged).Should().Be(PairingEvents.PcLidChangeFailed);
        PairingEvents.AllPcFailures.Should().Contain(PairingEvents.PcLidChangeFailed);
    }
}
