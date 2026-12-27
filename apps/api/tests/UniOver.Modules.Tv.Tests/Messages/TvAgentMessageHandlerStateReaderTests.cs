using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Agents;

namespace UniOver.Modules.Tv.Tests.Messages;

/// <summary>A leitura do corpo de <c>tv.state.v1</c>: os campos opcionais ausentes ou fora da lista viram <c>null</c>.</summary>
public class TvAgentMessageHandlerStateReaderTests
{
    private static readonly DateTimeOffset Now = new(2026, 10, 19, 12, 0, 0, TimeSpan.Zero);

    private static TvStateSnapshot Read(string optionalFields = "", string volume = "12", string app = "\"tv.app\"")
    {
        using var document = JsonDocument.Parse(
            $$"""{"power":"on","volume":{{volume}},"app":{{app}},"connection":"hot"{{optionalFields}}}""");
        return TvAgentMessageHandlerStateReader.ReadSnapshot(new InboundMessage(
            "pc-test", Guid.CreateVersion7(), AgentMessageTypes.TvStateV1, null, Now, document.RootElement.Clone()));
    }

    [Fact]
    public void RequiredFields_AreRead_AndMissingOptionalOnesAreNull()
    {
        Read().Should().Be(new TvStateSnapshot("on", 12, "tv.app", "hot", Now));
    }

    [Fact]
    public void NullVolumeAndApp_StayNull()
    {
        var snapshot = Read(volume: "null", app: "null");

        snapshot.Volume.Should().BeNull();
        snapshot.App.Should().BeNull();
    }

    [Fact]
    public void KnownOptionalValues_AreKept()
    {
        var snapshot = Read(""","adbPermission":"missing","adbPermissionReason":"not_paired","mode":"sleep" """);

        snapshot.AdbPermission.Should().Be("missing");
        snapshot.AdbPermissionReason.Should().Be("not_paired");
        snapshot.Mode.Should().Be("sleep");
    }

    [Theory]
    [InlineData(""","adbPermission":"other","adbPermissionReason":"Not Paired","mode":"other","wakeHints":["other"]""")]
    [InlineData(""","adbPermission":1,"adbPermissionReason":1,"mode":1,"wakeHints":"replug" """)]
    [InlineData(""","adbPermission":null,"adbPermissionReason":null,"mode":null,"wakeHints":[]""")]
    public void UnknownOptionalValues_BecomeNull(string optionalFields)
    {
        Read(optionalFields).Should().Be(new TvStateSnapshot("on", 12, "tv.app", "hot", Now));
    }

    [Fact]
    public void WakeHints_KeepOnlyKnownValues_WithoutRepeating()
    {
        Read(""","wakeHints":["replug","other",1,"replug","screenless_off"]""")
            .WakeHints.Should().Equal("replug", "screenless_off");
    }
}
