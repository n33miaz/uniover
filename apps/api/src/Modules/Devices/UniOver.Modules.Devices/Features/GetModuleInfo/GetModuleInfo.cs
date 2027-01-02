using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;

namespace UniOver.Modules.Devices.Features.GetModuleInfo;

/// <summary>
/// Nome e versão do módulo e o que a API sabe receber dos agentes além do básico (<c>Features</c>): o agente consulta isto
/// antes de declarar uma capacidade nova no <c>hello</c>, porque uma API anterior recusa capacidade que não conhece.
/// </summary>
public sealed record DevicesModuleInfo(string Module, string Version, IReadOnlyList<string> Features);

public sealed class GetModuleInfoHandler(string version, bool handoverEnabled = true, bool unlockApprovalEnabled = false, bool filesEnabled = false, bool tvPhoneAccessEnabled = true)
{
    /// <summary>Moving to the next instance before this one leaves. It enters by the route of <c>agent.handover.v1</c>: off with it.</summary>
    private const string SwapFeature = "transport.swap.v1";

    /// <summary>Mensagens opcionais que esta API aceita dos agentes (o agente só as usa se estiverem aqui).</summary>
    public static readonly IReadOnlyList<string> AgentFeatures = ["agent.diagnostics.v1", "tv.pair.v1", "tv.state.not_paired", "tv.state.waking", "tv.state.mode", "tv.state.hardware", "tv.state.adb_permission", "tv.state.wake_hints", "tv.adb.rebind.v1", "tv.presence.v1", "tv.permission.lease.v1", "tv.settings.open.v1", "tv.inputs.v1", "tv.text.v1", "tv.select.v1", "tv.target.v1", "tv.power.on.target.v1", "tv.power.off.target.v1", "tv.livre.v2", "tv.livre.sleep-no-install.v1", "tv.livre.notice.v1", "tv.livre.state.published_version", "pc.key.v2", "pc.rtc.v1", "tv.rtc.v1", "pc.rtc.reconcile.v1", "pc.screen.v1", "pc.screen.blocks.v1", "pc.abs.v1", "pc.text.v2", "pc.text.v3", "pc.click.v2", "transport.restart.v1", SwapFeature, "pc.pointer.zoom.v1", "pc.volume.v1", "pc.power.v2", "pc.power.hibernate.v1", "pc.power.cancel.v1", "pc.power.lid.v1", "pc.power.schedule.v1", "pc.media.state.v1", "pc.clipboard.v1", "pc.op.v1", "pc.device.v1", "pc.power.outcome.v1", "pc.power.outcome.ack.v1", "pc.target.v1", "pc.owner.v1", "pc.mouse.v1", "agent.handover.v1", "command.once.v1", "agent.keepalive.loop_lag", "agent.hello.uptime", "agent.hello.wake_mac", "agent.hello.startup_protector", "net.wake.v1", "pairing.machine_hash", "vacuum.v1"];

    /// <summary>Só listada com a aprovação ligada e uma chave válida: sem ela o agente não declara a capacidade.</summary>
    public const string UnlockFeature = "pc.unlock.v1";

    /// <summary>Só listada com os arquivos do PC ligados na API: sem ela o agente não declara a capacidade.</summary>
    public const string FilesFeature = "pc.files.v1";

    /// <summary>Ver se os arquivos estão ativos no PC, e desligá-los. Listada com <see cref="FilesFeature"/>.</summary>
    public const string FilesAccessFeature = "pc.files.access.v1";

    /// <summary>
    /// The PC takes the permission that a TV gave to the phone (ADR 0062). Listed unless turned off. <c>tv.access.v1</c> is never listed:
    /// the agent that only knows it erases by the TV, whoever gave the permission.
    /// </summary>
    public const string TvPhoneAccessFeature = "tv.access.v2";

    private readonly IReadOnlyList<string> features =
    [
        .. AgentFeatures.Where(feature => handoverEnabled || feature is not ("agent.handover.v1" or SwapFeature)),
        .. unlockApprovalEnabled ? [UnlockFeature] : Array.Empty<string>(),
        .. filesEnabled ? [FilesFeature, FilesAccessFeature] : Array.Empty<string>(),
        .. tvPhoneAccessEnabled ? [TvPhoneAccessFeature] : Array.Empty<string>(),
    ];

    public DevicesModuleInfo Handle() => new(DevicesModule.Name, version, features);
}

internal static class GetModuleInfoEndpoint
{
    // Pública como a dos outros módulos: nome, versão e as mensagens opcionais que aceita, nenhum dado do usuário.
    public static void MapGetModuleInfo(this IEndpointRouteBuilder group) =>
        group.MapGet("/info", (GetModuleInfoHandler handler) => TypedResults.Ok(handler.Handle())).AllowAnonymous();
}
