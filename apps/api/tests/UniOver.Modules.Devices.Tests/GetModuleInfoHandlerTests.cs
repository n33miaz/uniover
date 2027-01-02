using AwesomeAssertions;
using UniOver.BuildingBlocks.AgentProtocol;
using UniOver.Modules.Devices.Features.GetModuleInfo;

namespace UniOver.Modules.Devices.Tests;

public class GetModuleInfoHandlerTests
{
    [Fact]
    public void Handle_ReturnsTheModuleVersionAndTheAgentMessagesItAccepts()
    {
        var info = new GetModuleInfoHandler("1.2.3").Handle();

        info.Module.Should().Be("devices");
        info.Version.Should().Be("1.2.3");
        // O agente só declara e envia o diagnóstico se a API disser aqui que o aceita (rollout seguro).
        info.Features.Should().Contain(["agent.diagnostics.v1", "tv.pair.v1", "tv.state.not_paired"]);
        info.Features.Should().Contain("vacuum.v1", "o agente só declara o aspirador depois de a API o listar");
        info.Features.Should().Contain("tv.presence.v1", "o agente só declara a presença depois de a API a listar");
        info.Features.Should().Contain("tv.permission.lease.v1", "o agente só declara o aviso da tela de espera depois de a API o listar");
        info.Features.Should().Contain("tv.inputs.v1", "o agente só declara a lista de entradas depois de a API a listar");
        info.Features.Should().Contain("tv.settings.open.v1", "o agente só declara a abertura de telas da TV depois de a API a listar");
        info.Features.Should().Contain("tv.text.v1", "o agente só declara a digitação na Samsung depois de a API a listar");
        info.Features.Should().Contain("tv.target.v1", "the agent only declares that it checks the named TV once the API lists it");
        info.Features.Should().Contain("tv.power.on.target.v1", "the agent only declares that it turns on the named TV once the API lists it");
        info.Features.Should().Contain("tv.power.off.target.v1", "the agent only declares that it turns off the named TV once the API lists it");
        info.Features.Should().Contain("tv.livre.v2", "o agente só declara os acréscimos do TV Livre depois de a API os listar");
        info.Features.Should().Contain("tv.livre.sleep-no-install.v1", "o agente só declara o dormir sem instalar depois de a API o listar");
        info.Features.Should().Contain("tv.livre.notice.v1", "o agente só manda o aviso ao dono no resultado depois de a API o listar");
        info.Features.Should().Contain("tv.livre.state.published_version", "o agente só manda a versão publicada do launcher depois de a API aceitar o campo");
        info.Features.Should().Contain("pc.rtc.v1", "o agente só declara o canal direto depois de a API o listar");
        info.Features.Should().Contain("tv.rtc.v1", "o agente só declara as teclas da TV pelo canal depois de a API listar");
        info.Features.Should().Contain("pc.rtc.reconcile.v1", "o agente só reconcilia o canal direto depois de a API listar");
        info.Features.Should().Contain("tv.state.waking", "o agente só conta que a TV está ligando depois de a API aceitar o valor");
        info.Features.Should().Contain("tv.state.mode", "o agente só envia o modo da TV depois de a API aceitar o campo");
        info.Features.Should().Contain("tv.state.adb_permission", "o agente só conta a permissão do ADB no estado depois de a API aceitar o campo");
        info.Features.Should().Contain("tv.state.wake_hints", "o agente só conta os avisos de ligar pela rede depois de a API aceitar o campo");
        info.Features.Should().Contain("tv.adb.rebind.v1", "o agente só declara o refazer do registro do ADB depois de a API o listar");
        info.Features.Should().Contain("transport.restart.v1", "o agente só declara que entende o fechamento 4411 depois de a API o listar");
        info.Features.Should().Contain("transport.swap.v1", "the agent only declares that it moves before the server leaves once the API lists it");
        info.Features.Should().Contain("command.once.v1", "the agent only declares that it does a touch once after the API lists it");
        info.Features.Should().Contain("agent.handover.v1", "a passagem continua disponível por padrão");
        info.Features.Should().Contain("agent.keepalive.loop_lag", "o agente só manda o atraso do laço no batimento depois de a API aceitar o campo");
        info.Features.Should().Contain("agent.hello.uptime", "o agente só manda o tempo ligado no hello depois de a API aceitar o campo");
        info.Features.Should().Contain(["agent.hello.wake_mac", "net.wake.v1"], "the agent only reports its wake address, and only offers to wake others, once the API lists them");
        info.Features.Should().Contain("agent.hello.startup_protector", "an API from before the field would refuse the whole hello");
        info.Features.Should().Contain("pairing.machine_hash", "o agente só manda a identidade do PC no pareamento depois de a API aceitar o campo");
    }

    [Fact]
    public void TvStateModeFeature_AcceptsAReportFromAnAgentThatOmitsMode()
    {
        var info = new GetModuleInfoHandler("1.2.3").Handle();
        info.Features.Should().Contain("tv.state.mode");

        var result = new AgentEnvelopeValidator().Validate("""
            {
              "v": 1, "id": "0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e9f", "type": "tv.state.v1",
              "source": "agent:pc-casa", "target": "api", "ts": "2026-10-18T14:00:00Z",
              "correlationId": null,
              "body": { "power": "off", "volume": null, "app": null, "connection": "hot" }
            }
            """u8.ToArray());

        result.IsSuccess.Should().BeTrue(result.IsFailure ? result.Error.Message : string.Empty);
    }

    [Fact]
    public void Handle_OmitsTheHandoverFeatureWhenItIsGloballyDisabled()
    {
        var info = new GetModuleInfoHandler("1.2.3", handoverEnabled: false).Handle();

        info.Features.Should().NotContain("agent.handover.v1").And.NotContain("transport.swap.v1", "the swap enters by the same route");
        info.Features.Should().Contain("pc.rtc.v1");
    }

    [Fact]
    public void Handle_ListsThePermissionOfThePhone_AndNeverItsFirstVersion()
    {
        var info = new GetModuleInfoHandler("1.2.3").Handle();

        info.Features.Should().Contain("tv.access.v2", "the agent only declares it after the API lists it");
        info.Features.Should().NotContain("tv.access.v1", "that agent erases by the TV, whoever gave the permission");
    }

    [Fact]
    public void Handle_OmitsThePermissionOfThePhoneWhenItIsTurnedOff()
    {
        var info = new GetModuleInfoHandler("1.2.3", tvPhoneAccessEnabled: false).Handle();

        info.Features.Should().NotContain(f => f.StartsWith("tv.access.", StringComparison.Ordinal));
        info.Features.Should().Contain("tv.select.v1");
    }
}
