using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcVolumeStoreTests
{
    [Fact]
    public void KeepsTheLastVolumeOfEachAgentSeparately()
    {
        var store = new PcVolumeStore();
        store.Get("pc-casa").Should().BeNull();
        store.Set("pc-casa", new PcVolumeState(40, false));
        store.Set("outro", new PcVolumeState(10, true));
        store.Set("pc-casa", new PcVolumeState(55, true));

        store.Get("pc-casa").Should().Be(new PcVolumeState(55, true));
        store.Get("outro").Should().Be(new PcVolumeState(10, true));
    }

    private static AgentPresenceInfo Presence(string slug, bool connected, DateTimeOffset? helloAt) =>
        new(slug, connected, DateTimeOffset.UnixEpoch, "0.1.0", [], null, null, null, null, helloAt);

    [Fact]
    public void ALevelFromAnEarlierSessionIsDropped_WhenTheAgentDropsOrStartsANewConnection()
    {
        var store = new PcVolumeStore();
        store.Set("pc-casa", new PcVolumeState(20, false));
        store.Set("outro", new PcVolumeState(70, false));

        // Mensagens de presença de uma sessão com hello não mexem em nada (nem as de outro agente).
        store.OnPresenceChanged(Presence("pc-casa", true, DateTimeOffset.UnixEpoch));
        store.Get("pc-casa").Should().Be(new PcVolumeState(20, false));

        // Queda: o nível se vai.
        store.OnPresenceChanged(Presence("pc-casa", false, DateTimeOffset.UnixEpoch));
        store.Get("pc-casa").Should().BeNull();
        store.Get("outro").Should().Be(new PcVolumeState(70, false));

        // Volta (conexão nova, ainda sem hello): o que chegar depois é da sessão nova e vale.
        store.Set("pc-casa", new PcVolumeState(30, false));
        store.OnPresenceChanged(Presence("pc-casa", true, null));
        store.Get("pc-casa").Should().BeNull("o 30 era da sessão anterior à conexão nova");
        store.Set("pc-casa", new PcVolumeState(80, false));
        store.Get("pc-casa").Should().Be(new PcVolumeState(80, false));
    }

    [Fact]
    public async Task TheAgentMessageHandler_StoresTheVolumeTheAgentSent()
    {
        var volume = new PcVolumeStore();
        var handler = new PcAgentMessageHandler(
            new PcAppsStore(),
            new PcRtcAnswers(TimeProvider.System),
            new PcRtcClosures(new PcRtcSessions(TimeProvider.System), null!, null!, null!, null!, TimeProvider.System),
            volume,
            new PcDeviceStates(TimeProvider.System));
        var body = JsonDocument.Parse("{\"level\":62,\"muted\":true,\"at\":\"2026-11-09T14:00:00Z\"}").RootElement.Clone();

        handler.HandledTypes.Should().Contain(AgentMessageTypes.PcVolumeStateV1);
        await handler.HandleAsync(
            new InboundMessage("pc-casa", Guid.CreateVersion7(), AgentMessageTypes.PcVolumeStateV1, null, DateTimeOffset.UtcNow, body),
            TestContext.Current.CancellationToken);

        volume.Get("pc-casa").Should().Be(new PcVolumeState(62, true));
    }
}
