using System.Collections.Frozen;
using UniOver.BuildingBlocks.AgentProtocol.Generated;

namespace UniOver.Modules.Devices.Features.Agents;

/// <summary>
/// Quem manda cada tipo de mensagem, como o <c>asyncapi.yaml</c> declara (canal de comandos: API para agente;
/// canal de eventos: agente para API). O agente que manda um tipo que só a API manda (por exemplo uma tecla de
/// TV) está fora do contrato, mesmo com o formato certo. Tipo novo no contrato precisa entrar numa das duas
/// listas (ou nas dos serviços de presença e da tela de entrada, que têm canal próprio): um teste falha enquanto houver
/// tipo sem direção.
/// </summary>
internal static class AgentMessageDirections
{
    private const string AgentKeepAlive = "agent.keepalive.v1";
    private const string ApiKeepAlive = "api.keepalive.v1";

    /// <summary>Tipos que o agente envia à API.</summary>
    public static FrozenSet<string> FromAgent { get; } = new[]
    {
        AgentMessageTypes.AgentHelloV1,
        AgentKeepAlive,
        AgentMessageTypes.AgentDiagnosticsV1,
        AgentMessageTypes.AgentLogsV1,
        AgentMessageTypes.AgentUpdateStatusV1,
        AgentMessageTypes.CommandResultV1,
        AgentMessageTypes.PcAppsV1,
        AgentMessageTypes.PcVolumeStateV1,
        AgentMessageTypes.PcMediaStateV1,
        AgentMessageTypes.PcPowerLidStateV1,
        AgentMessageTypes.PcClipboardV1,
        AgentMessageTypes.PcFilesRootsV1,
        AgentMessageTypes.PcFilesListV1,
        AgentMessageTypes.PcFilesPutReadyV1,
        AgentMessageTypes.PcFilesGetReadyV1,
        AgentMessageTypes.PcFilesAccessV1,
        AgentMessageTypes.PcDeviceStateV1,
        AgentMessageTypes.PcPowerOutcomeV1,
        AgentMessageTypes.PcRtcAnswerV1,
        AgentMessageTypes.PcRtcClosedV1,
        AgentMessageTypes.PcRtcReconcileV1,
        AgentMessageTypes.PcUnlockCodesV1,
        AgentMessageTypes.PcUnlockResultV1,
        AgentMessageTypes.TvAccessOfferV1,
        AgentMessageTypes.TvAppsV1,
        AgentMessageTypes.TvAppsV2,
        AgentMessageTypes.TvCleanupResultV1,
        AgentMessageTypes.TvDiscoveryV1,
        AgentMessageTypes.TvInputsV1,
        AgentMessageTypes.TvPermissionV1,
        AgentMessageTypes.TvLivreStateV1,
        AgentMessageTypes.TvStateV1,
        AgentMessageTypes.TvWatchdogV1,
        AgentMessageTypes.VacuumKeyOfferV1,
        AgentMessageTypes.VacuumStateV1,
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>
    /// Tipos que só o serviço de presença envia, e só pela rota de presença (ADR 0025). Não entram em
    /// <see cref="FromAgent"/>: o canal do agente os recusa como fora de direção.
    /// </summary>
    public static FrozenSet<string> FromPresenceService { get; } = new[]
    {
        AgentMessageTypes.PresenceStateV1,
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>
    /// Tipos que só o serviço da tela de entrada envia, e só pela rota própria (ADR 0046). Os canais do agente e da
    /// presença os recusam.
    /// </summary>
    public static FrozenSet<string> FromPrelogonService { get; } = new[]
    {
        AgentMessageTypes.PrelogonStateV1,
        AgentMessageTypes.PrelogonAnswerV1,
        AgentMessageTypes.PrelogonChallengeV1,
        AgentMessageTypes.PrelogonResultV1,
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>Tipos que a API envia só ao serviço da tela de entrada, nunca ao agente (ADR 0046).</summary>
    public static FrozenSet<string> ToPrelogonService { get; } = new[]
    {
        AgentMessageTypes.PrelogonOfferV1,
        AgentMessageTypes.PrelogonProofV1,
    }.ToFrozenSet(StringComparer.Ordinal);

    /// <summary>Tipos que a API envia ao agente.</summary>
    public static FrozenSet<string> ToAgent { get; } = new[]
    {
        ApiKeepAlive,
        AgentMessageTypes.AgentHandoverAcceptedV1,
        AgentMessageTypes.ApiRestartV1,
        AgentMessageTypes.AgentLogsRequestV1,
        AgentMessageTypes.AgentMaintenanceV1,
        AgentMessageTypes.NetWakeV1,
        AgentMessageTypes.PcAppLaunchV1,
        AgentMessageTypes.PcClickV1,
        AgentMessageTypes.PcClickV2,
        AgentMessageTypes.PcKeyV1,
        AgentMessageTypes.PcKeyV2,
        AgentMessageTypes.PcMediaV1,
        AgentMessageTypes.PcMediaQueryV1,
        AgentMessageTypes.PcClipboardQueryV1,
        AgentMessageTypes.PcClipboardSetV1,
        AgentMessageTypes.PcFilesRootsQueryV1,
        AgentMessageTypes.PcFilesListQueryV1,
        AgentMessageTypes.PcFilesChangeV1,
        AgentMessageTypes.PcFilesPutBeginV1,
        AgentMessageTypes.PcFilesGetBeginV1,
        AgentMessageTypes.PcFilesCancelV1,
        AgentMessageTypes.PcFilesAccessQueryV1,
        AgentMessageTypes.PcFilesAccessOffV1,
        AgentMessageTypes.PcPointerV1,
        AgentMessageTypes.PcPointerZoomV1,
        // Pelo contrato vão no sentido dos comandos, mas só pelo canal direto (o agente as recusa pela nuvem); a API não as manda.
        AgentMessageTypes.PcPointerAbsV1,
        AgentMessageTypes.PcTapV1,
        AgentMessageTypes.PcPowerV1,
        AgentMessageTypes.PcPowerV2,
        AgentMessageTypes.PcPowerLidV1,
        AgentMessageTypes.PcRtcCandidateV1,
        AgentMessageTypes.PcRtcCloseV1,
        AgentMessageTypes.PcRtcExtendV1,
        AgentMessageTypes.PcRtcOfferV1,
        AgentMessageTypes.PcRtcReconciledV1,
        AgentMessageTypes.PcPowerOutcomeAckV1,
        AgentMessageTypes.PcTextV1,
        AgentMessageTypes.PcTextV2,
        AgentMessageTypes.PcTextV3,
        AgentMessageTypes.PcUnlockProofsV1,
        AgentMessageTypes.PcUnlockRequestV1,
        AgentMessageTypes.PcVolumeV1,
        AgentMessageTypes.TvAccessBeginV1,
        AgentMessageTypes.TvAccessPutV1,
        AgentMessageTypes.TvAccessDropV1,
        AgentMessageTypes.TvAccessDropV2,
        AgentMessageTypes.TvAppLaunchV1,
        AgentMessageTypes.TvAppsRefreshV1,
        AgentMessageTypes.TvCleanupConfigV1,
        AgentMessageTypes.TvCleanupV1,
        AgentMessageTypes.TvDiscoverV1,
        AgentMessageTypes.TvSelectV1,
        AgentMessageTypes.TvKeyV1,
        AgentMessageTypes.TvKeyV2,
        AgentMessageTypes.TvKeyV3,
        AgentMessageTypes.TvPairV1,
        AgentMessageTypes.TvAdbRebindV1,
        AgentMessageTypes.TvPermissionRequestV1,
        AgentMessageTypes.TvPermissionLeaseV1,
        AgentMessageTypes.TvLivrePhotoV1,
        AgentMessageTypes.TvLivreV1,
        AgentMessageTypes.TvPowerOffV1,
        AgentMessageTypes.TvPowerOnV1,
        AgentMessageTypes.TvPresenceV1,
        AgentMessageTypes.TvSettingsOpenV1,
        AgentMessageTypes.TvInputsRefreshV1,
        AgentMessageTypes.TvInputSelectV1,
        AgentMessageTypes.TvTextV1,
        AgentMessageTypes.TvWakeV1,
        AgentMessageTypes.VacuumKeyBeginV1,
        AgentMessageTypes.VacuumKeyPutV1,
        AgentMessageTypes.VacuumKeepV1,
        AgentMessageTypes.VacuumReadV1,
        AgentMessageTypes.VacuumCommandV1,
    }.ToFrozenSet(StringComparer.Ordinal);
}
