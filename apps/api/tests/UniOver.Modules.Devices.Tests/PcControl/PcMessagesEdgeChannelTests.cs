using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites do <c>PcMessages</c>: área de transferência, canal direto e entrega.</summary>
public sealed class PcMessagesEdgeChannelTests
{
    // ---- área de transferência e aplicativos ----

    [Fact]
    public void ClipboardQueryAndMediaQuery_HaveAnEmptyBody()
    {
        PcMessages.ClipboardQuery().Body.EnumerateObject().Should().BeEmpty();
        PcMessages.MediaQuery().Body.EnumerateObject().Should().BeEmpty();
    }

    [Fact]
    public void ClipboardSet_WithAnEmptyText_IsRefusedByTheContractConverter_SoTheRouteMustRefuseItFirst() =>
        FluentActions.Invoking(() => PcMessages.ClipboardSet("")).Should().Throw<Exception>();

    // ---- canal direto ----

    [Fact]
    public void RtcOffer_WithoutScopes_OmitsTheFieldsOfNewerAgents()
    {
        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600).Body;

        body.TryGetProperty("scopes", out _).Should().BeFalse();
        body.TryGetProperty("ticket", out _).Should().BeFalse();
        body.TryGetProperty("parentSessionId", out _).Should().BeFalse();
        body.GetProperty("tokenTtlSeconds").GetInt32().Should().Be(30);
        body.GetProperty("maxLifetimeSeconds").GetInt32().Should().Be(600);
    }

    [Fact]
    public void RtcOffer_AnUnknownScopeName_FallsBackToPc()
    {
        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600, scopes: ["admin", "tv", "screen"]).Body;

        body.GetProperty("scopes").EnumerateArray().Select(e => e.GetString()).Should().Equal("pc", "tv", "screen");
    }

    [Fact]
    public void RtcOffer_AnEmptyScopeList_SendsAnEmptyArray_NotNull()
    {
        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600, scopes: []).Body;

        body.GetProperty("scopes").GetArrayLength().Should().Be(0);
    }

    [Fact]
    public void RtcOffer_TicketAndParent_AreSentOnlyWhenGiven()
    {
        var parent = Guid.NewGuid();

        var body = PcMessages.RtcOffer(Guid.NewGuid(), "sdp", "token", 30, 600, ticket: "t-1", parentSessionId: parent).Body;

        body.GetProperty("ticket").GetString().Should().Be("t-1");
        body.GetProperty("parentSessionId").GetGuid().Should().Be(parent);
    }

    [Fact]
    public void RtcCandidate_AnEmptyCandidate_IsRefusedByTheContractConverter() =>
        FluentActions.Invoking(() => PcMessages.RtcCandidate(Guid.NewGuid(), "", null, null)).Should().Throw<Exception>();

    [Fact]
    public void RtcCandidate_WithNullMidAndIndex_OmitsBothFields()
    {
        var body = PcMessages.RtcCandidate(Guid.NewGuid(), "candidate:1", null, null).Body;

        body.TryGetProperty("sdpMid", out _).Should().BeFalse();
        body.TryGetProperty("sdpMLineIndex", out _).Should().BeFalse();
    }

    [Fact]
    public void RtcCandidate_KeepsAZeroLineIndex()
    {
        var body = PcMessages.RtcCandidate(Guid.NewGuid(), "candidate:1", "0", 0).Body;

        body.GetProperty("sdpMLineIndex").GetInt64().Should().Be(0);
        body.GetProperty("sdpMid").GetString().Should().Be("0");
    }

    [Fact]
    public void RtcReconciled_ListsExactlyTheOneSession()
    {
        var id = Guid.NewGuid();

        var body = PcMessages.RtcReconciled(id).Body;

        body.GetProperty("sessionIds").EnumerateArray().Select(e => e.GetGuid()).Should().Equal(id);
    }

    // ---- entrega ----

    [Fact]
    public void EveryCommandIsLive_SoItFailsAtOnceWithoutASession()
    {
        var all = new[]
        {
            PcMessages.Pointer(1, 1, 0, 0),
            PcMessages.Click(PcClickV1BodyButton.Left, PcClickV1BodyAction.Click),
            PcMessages.Key(PcKeyV1BodyKey.A, []),
            PcMessages.Text("a"),
            PcMessages.Media(PcMediaV1BodyAction.Next, 1),
            PcMessages.Zoom(1),
            PcMessages.Volume(10, null),
            PcMessages.Power(PcPowerV1BodyAction.Lock),
            PcMessages.PowerV2(PcPowerV2BodyAction.Hibernate),
            PcMessages.AppLaunch("app"),
            PcMessages.MediaQuery(),
            PcMessages.ClipboardQuery(),
            PcMessages.ClipboardSet("x"),
            PcMessages.RtcClose(Guid.NewGuid(), PcRtcCloseV1BodyReason.Requested),
            PcMessages.RtcReconciled(Guid.NewGuid()),
            PcMessages.PowerOutcomeAck(Guid.NewGuid(), "done"),
        };

        all.Should().OnlyContain(message => message.Delivery == AgentDelivery.Immediate);
        all.Select(message => message.Type).Should().OnlyHaveUniqueItems();
    }
}
