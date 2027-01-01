using System.Text.Json;
using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol.Generated;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Tests.PcControl;

public sealed class PcAppsStoreTests
{
    [Fact]
    public void KeepsTheListOfEachAgentSeparately_AndReplacesItWhole()
    {
        var store = new PcAppsStore();
        store.Get("pc-casa").Should().BeEmpty();
        store.Set("pc-casa", [new PcApp("navegador", "Navegador"), new PcApp("notas", "Notas")]);
        store.Set("outro", [new PcApp("jogo", "Jogo")]);

        store.Get("pc-casa").Select(a => a.Id).Should().Equal("navegador", "notas");
        store.Get("outro").Should().ContainSingle().Which.Id.Should().Be("jogo");

        store.Set("pc-casa", []);
        store.Get("pc-casa").Should().BeEmpty("a lista é sempre completa: vazia limpa os favoritos");
    }

    [Fact]
    public async Task TheAgentMessageHandler_StoresTheIdsAndNamesTheAgentSent()
    {
        var store = new PcAppsStore();
        var handler = new PcAgentMessageHandler(store, new PcRtcAnswers(TimeProvider.System), new PcRtcClosures(new PcRtcSessions(TimeProvider.System), null!, null!, null!, null!, TimeProvider.System), new PcVolumeStore(), new PcDeviceStates(TimeProvider.System));
        var body = JsonDocument.Parse(
            "{\"apps\":[{\"id\":\"navegador\",\"label\":\"Navegador\"},{\"id\":\"notas\",\"label\":\"Notas\"}],\"at\":\"2026-11-01T14:00:00Z\"}")
            .RootElement.Clone();

        handler.HandledTypes.Should().Contain(AgentMessageTypes.PcAppsV1);
        await handler.HandleAsync(
            new InboundMessage("pc-casa", Guid.CreateVersion7(), AgentMessageTypes.PcAppsV1, null, DateTimeOffset.UtcNow, body),
            TestContext.Current.CancellationToken);

        store.Get("pc-casa").Should().Equal(new PcApp("navegador", "Navegador"), new PcApp("notas", "Notas"));
    }
}
