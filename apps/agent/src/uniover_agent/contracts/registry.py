# GERADO por `npm --prefix contracts run generate` — não editar.
# ruff: noqa
# fmt: off
"""Liga o campo `type` ao modelo da mensagem."""

from __future__ import annotations

from pydantic import BaseModel

from .envelope import Envelope
from .agent_diagnostics_v1 import AgentDiagnosticsV1Message
from .agent_handover_accepted_v1 import AgentHandoverAcceptedV1Message
from .agent_hello_v1 import AgentHelloV1Message
from .agent_keepalive_v1 import AgentKeepaliveV1Message
from .agent_logs_request_v1 import AgentLogsRequestV1Message
from .agent_logs_v1 import AgentLogsV1Message
from .agent_maintenance_v1 import AgentMaintenanceV1Message
from .agent_update_status_v1 import AgentUpdateStatusV1Message
from .api_keepalive_v1 import ApiKeepaliveV1Message
from .api_restart_v1 import ApiRestartV1Message
from .command_result_v1 import CommandResultV1Message
from .net_wake_v1 import NetWakeV1Message
from .pc_app_launch_v1 import PcAppLaunchV1Message
from .pc_apps_v1 import PcAppsV1Message
from .pc_click_v1 import PcClickV1Message
from .pc_click_v2 import PcClickV2Message
from .pc_clipboard_query_v1 import PcClipboardQueryV1Message
from .pc_clipboard_set_v1 import PcClipboardSetV1Message
from .pc_clipboard_v1 import PcClipboardV1Message
from .pc_device_state_v1 import PcDeviceStateV1Message
from .pc_files_access_off_v1 import PcFilesAccessOffV1Message
from .pc_files_access_query_v1 import PcFilesAccessQueryV1Message
from .pc_files_access_v1 import PcFilesAccessV1Message
from .pc_files_cancel_v1 import PcFilesCancelV1Message
from .pc_files_change_v1 import PcFilesChangeV1Message
from .pc_files_get_begin_v1 import PcFilesGetBeginV1Message
from .pc_files_get_ready_v1 import PcFilesGetReadyV1Message
from .pc_files_list_query_v1 import PcFilesListQueryV1Message
from .pc_files_list_v1 import PcFilesListV1Message
from .pc_files_put_begin_v1 import PcFilesPutBeginV1Message
from .pc_files_put_ready_v1 import PcFilesPutReadyV1Message
from .pc_files_roots_query_v1 import PcFilesRootsQueryV1Message
from .pc_files_roots_v1 import PcFilesRootsV1Message
from .pc_key_v1 import PcKeyV1Message
from .pc_key_v2 import PcKeyV2Message
from .pc_media_query_v1 import PcMediaQueryV1Message
from .pc_media_state_v1 import PcMediaStateV1Message
from .pc_media_v1 import PcMediaV1Message
from .pc_pointer_abs_v1 import PcPointerAbsV1Message
from .pc_pointer_v1 import PcPointerV1Message
from .pc_pointer_zoom_v1 import PcPointerZoomV1Message
from .pc_power_lid_state_v1 import PcPowerLidStateV1Message
from .pc_power_lid_v1 import PcPowerLidV1Message
from .pc_power_outcome_ack_v1 import PcPowerOutcomeAckV1Message
from .pc_power_outcome_v1 import PcPowerOutcomeV1Message
from .pc_power_v1 import PcPowerV1Message
from .pc_power_v2 import PcPowerV2Message
from .pc_rtc_answer_v1 import PcRtcAnswerV1Message
from .pc_rtc_candidate_v1 import PcRtcCandidateV1Message
from .pc_rtc_close_v1 import PcRtcCloseV1Message
from .pc_rtc_closed_v1 import PcRtcClosedV1Message
from .pc_rtc_extend_v1 import PcRtcExtendV1Message
from .pc_rtc_offer_v1 import PcRtcOfferV1Message
from .pc_rtc_reconcile_v1 import PcRtcReconcileV1Message
from .pc_rtc_reconciled_v1 import PcRtcReconciledV1Message
from .pc_tap_v1 import PcTapV1Message
from .pc_text_v1 import PcTextV1Message
from .pc_text_v2 import PcTextV2Message
from .pc_text_v3 import PcTextV3Message
from .pc_unlock_codes_v1 import PcUnlockCodesV1Message
from .pc_unlock_proofs_v1 import PcUnlockProofsV1Message
from .pc_unlock_request_v1 import PcUnlockRequestV1Message
from .pc_unlock_result_v1 import PcUnlockResultV1Message
from .pc_volume_state_v1 import PcVolumeStateV1Message
from .pc_volume_v1 import PcVolumeV1Message
from .prelogon_answer_v1 import PrelogonAnswerV1Message
from .prelogon_challenge_v1 import PrelogonChallengeV1Message
from .prelogon_offer_v1 import PrelogonOfferV1Message
from .prelogon_proof_v1 import PrelogonProofV1Message
from .prelogon_result_v1 import PrelogonResultV1Message
from .prelogon_state_v1 import PrelogonStateV1Message
from .presence_state_v1 import PresenceStateV1Message
from .tv_access_begin_v1 import TvAccessBeginV1Message
from .tv_access_drop_v1 import TvAccessDropV1Message
from .tv_access_drop_v2 import TvAccessDropV2Message
from .tv_access_offer_v1 import TvAccessOfferV1Message
from .tv_access_put_v1 import TvAccessPutV1Message
from .tv_adb_rebind_v1 import TvAdbRebindV1Message
from .tv_app_launch_v1 import TvAppLaunchV1Message
from .tv_apps_refresh_v1 import TvAppsRefreshV1Message
from .tv_apps_v1 import TvAppsV1Message
from .tv_apps_v2 import TvAppsV2Message
from .tv_cleanup_config_v1 import TvCleanupConfigV1Message
from .tv_cleanup_result_v1 import TvCleanupResultV1Message
from .tv_cleanup_v1 import TvCleanupV1Message
from .tv_discover_v1 import TvDiscoverV1Message
from .tv_discovery_v1 import TvDiscoveryV1Message
from .tv_input_select_v1 import TvInputSelectV1Message
from .tv_inputs_refresh_v1 import TvInputsRefreshV1Message
from .tv_inputs_v1 import TvInputsV1Message
from .tv_key_v1 import TvKeyV1Message
from .tv_key_v2 import TvKeyV2Message
from .tv_key_v3 import TvKeyV3Message
from .tv_livre_photo_v1 import TvLivrePhotoV1Message
from .tv_livre_state_v1 import TvLivreStateV1Message
from .tv_livre_v1 import TvLivreV1Message
from .tv_pair_v1 import TvPairV1Message
from .tv_permission_lease_v1 import TvPermissionLeaseV1Message
from .tv_permission_request_v1 import TvPermissionRequestV1Message
from .tv_permission_v1 import TvPermissionV1Message
from .tv_power_off_v1 import TvPowerOffV1Message
from .tv_power_on_v1 import TvPowerOnV1Message
from .tv_presence_v1 import TvPresenceV1Message
from .tv_select_v1 import TvSelectV1Message
from .tv_settings_open_v1 import TvSettingsOpenV1Message
from .tv_state_v1 import TvStateV1Message
from .tv_text_v1 import TvTextV1Message
from .tv_wake_v1 import TvWakeV1Message
from .tv_watchdog_v1 import TvWatchdogV1Message
from .vacuum_command_v1 import VacuumCommandV1Message
from .vacuum_keep_v1 import VacuumKeepV1Message
from .vacuum_key_begin_v1 import VacuumKeyBeginV1Message
from .vacuum_key_offer_v1 import VacuumKeyOfferV1Message
from .vacuum_key_put_v1 import VacuumKeyPutV1Message
from .vacuum_read_v1 import VacuumReadV1Message
from .vacuum_state_v1 import VacuumStateV1Message

ENVELOPE_MODEL: type[BaseModel] = Envelope

MESSAGE_MODELS: dict[str, type[BaseModel]] = {
    "agent.diagnostics.v1": AgentDiagnosticsV1Message,
    "agent.handover.accepted.v1": AgentHandoverAcceptedV1Message,
    "agent.hello.v1": AgentHelloV1Message,
    "agent.keepalive.v1": AgentKeepaliveV1Message,
    "agent.logs.request.v1": AgentLogsRequestV1Message,
    "agent.logs.v1": AgentLogsV1Message,
    "agent.maintenance.v1": AgentMaintenanceV1Message,
    "agent.update.status.v1": AgentUpdateStatusV1Message,
    "api.keepalive.v1": ApiKeepaliveV1Message,
    "api.restart.v1": ApiRestartV1Message,
    "command.result.v1": CommandResultV1Message,
    "net.wake.v1": NetWakeV1Message,
    "pc.app.launch.v1": PcAppLaunchV1Message,
    "pc.apps.v1": PcAppsV1Message,
    "pc.click.v1": PcClickV1Message,
    "pc.click.v2": PcClickV2Message,
    "pc.clipboard.query.v1": PcClipboardQueryV1Message,
    "pc.clipboard.set.v1": PcClipboardSetV1Message,
    "pc.clipboard.v1": PcClipboardV1Message,
    "pc.device.state.v1": PcDeviceStateV1Message,
    "pc.files.access.off.v1": PcFilesAccessOffV1Message,
    "pc.files.access.query.v1": PcFilesAccessQueryV1Message,
    "pc.files.access.v1": PcFilesAccessV1Message,
    "pc.files.cancel.v1": PcFilesCancelV1Message,
    "pc.files.change.v1": PcFilesChangeV1Message,
    "pc.files.get.begin.v1": PcFilesGetBeginV1Message,
    "pc.files.get.ready.v1": PcFilesGetReadyV1Message,
    "pc.files.list.query.v1": PcFilesListQueryV1Message,
    "pc.files.list.v1": PcFilesListV1Message,
    "pc.files.put.begin.v1": PcFilesPutBeginV1Message,
    "pc.files.put.ready.v1": PcFilesPutReadyV1Message,
    "pc.files.roots.query.v1": PcFilesRootsQueryV1Message,
    "pc.files.roots.v1": PcFilesRootsV1Message,
    "pc.key.v1": PcKeyV1Message,
    "pc.key.v2": PcKeyV2Message,
    "pc.media.query.v1": PcMediaQueryV1Message,
    "pc.media.state.v1": PcMediaStateV1Message,
    "pc.media.v1": PcMediaV1Message,
    "pc.pointer.abs.v1": PcPointerAbsV1Message,
    "pc.pointer.v1": PcPointerV1Message,
    "pc.pointer.zoom.v1": PcPointerZoomV1Message,
    "pc.power.lid.state.v1": PcPowerLidStateV1Message,
    "pc.power.lid.v1": PcPowerLidV1Message,
    "pc.power.outcome.ack.v1": PcPowerOutcomeAckV1Message,
    "pc.power.outcome.v1": PcPowerOutcomeV1Message,
    "pc.power.v1": PcPowerV1Message,
    "pc.power.v2": PcPowerV2Message,
    "pc.rtc.answer.v1": PcRtcAnswerV1Message,
    "pc.rtc.candidate.v1": PcRtcCandidateV1Message,
    "pc.rtc.close.v1": PcRtcCloseV1Message,
    "pc.rtc.closed.v1": PcRtcClosedV1Message,
    "pc.rtc.extend.v1": PcRtcExtendV1Message,
    "pc.rtc.offer.v1": PcRtcOfferV1Message,
    "pc.rtc.reconcile.v1": PcRtcReconcileV1Message,
    "pc.rtc.reconciled.v1": PcRtcReconciledV1Message,
    "pc.tap.v1": PcTapV1Message,
    "pc.text.v1": PcTextV1Message,
    "pc.text.v2": PcTextV2Message,
    "pc.text.v3": PcTextV3Message,
    "pc.unlock.codes.v1": PcUnlockCodesV1Message,
    "pc.unlock.proofs.v1": PcUnlockProofsV1Message,
    "pc.unlock.request.v1": PcUnlockRequestV1Message,
    "pc.unlock.result.v1": PcUnlockResultV1Message,
    "pc.volume.state.v1": PcVolumeStateV1Message,
    "pc.volume.v1": PcVolumeV1Message,
    "prelogon.answer.v1": PrelogonAnswerV1Message,
    "prelogon.challenge.v1": PrelogonChallengeV1Message,
    "prelogon.offer.v1": PrelogonOfferV1Message,
    "prelogon.proof.v1": PrelogonProofV1Message,
    "prelogon.result.v1": PrelogonResultV1Message,
    "prelogon.state.v1": PrelogonStateV1Message,
    "presence.state.v1": PresenceStateV1Message,
    "tv.access.begin.v1": TvAccessBeginV1Message,
    "tv.access.drop.v1": TvAccessDropV1Message,
    "tv.access.drop.v2": TvAccessDropV2Message,
    "tv.access.offer.v1": TvAccessOfferV1Message,
    "tv.access.put.v1": TvAccessPutV1Message,
    "tv.adb.rebind.v1": TvAdbRebindV1Message,
    "tv.app.launch.v1": TvAppLaunchV1Message,
    "tv.apps.refresh.v1": TvAppsRefreshV1Message,
    "tv.apps.v1": TvAppsV1Message,
    "tv.apps.v2": TvAppsV2Message,
    "tv.cleanup.config.v1": TvCleanupConfigV1Message,
    "tv.cleanup.result.v1": TvCleanupResultV1Message,
    "tv.cleanup.v1": TvCleanupV1Message,
    "tv.discover.v1": TvDiscoverV1Message,
    "tv.discovery.v1": TvDiscoveryV1Message,
    "tv.input.select.v1": TvInputSelectV1Message,
    "tv.inputs.refresh.v1": TvInputsRefreshV1Message,
    "tv.inputs.v1": TvInputsV1Message,
    "tv.key.v1": TvKeyV1Message,
    "tv.key.v2": TvKeyV2Message,
    "tv.key.v3": TvKeyV3Message,
    "tv.livre.photo.v1": TvLivrePhotoV1Message,
    "tv.livre.state.v1": TvLivreStateV1Message,
    "tv.livre.v1": TvLivreV1Message,
    "tv.pair.v1": TvPairV1Message,
    "tv.permission.lease.v1": TvPermissionLeaseV1Message,
    "tv.permission.request.v1": TvPermissionRequestV1Message,
    "tv.permission.v1": TvPermissionV1Message,
    "tv.power.off.v1": TvPowerOffV1Message,
    "tv.power.on.v1": TvPowerOnV1Message,
    "tv.presence.v1": TvPresenceV1Message,
    "tv.select.v1": TvSelectV1Message,
    "tv.settings.open.v1": TvSettingsOpenV1Message,
    "tv.state.v1": TvStateV1Message,
    "tv.text.v1": TvTextV1Message,
    "tv.wake.v1": TvWakeV1Message,
    "tv.watchdog.v1": TvWatchdogV1Message,
    "vacuum.command.v1": VacuumCommandV1Message,
    "vacuum.keep.v1": VacuumKeepV1Message,
    "vacuum.key.begin.v1": VacuumKeyBeginV1Message,
    "vacuum.key.offer.v1": VacuumKeyOfferV1Message,
    "vacuum.key.put.v1": VacuumKeyPutV1Message,
    "vacuum.read.v1": VacuumReadV1Message,
    "vacuum.state.v1": VacuumStateV1Message,
}
