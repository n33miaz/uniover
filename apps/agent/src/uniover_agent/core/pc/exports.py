"""O que `uniover_agent.core.pc` oferece; carregado inteiro no primeiro nome pedido a ele."""

from uniover_agent.core.pc.apps import PcApp, parse_favorites, slugify
from uniover_agent.core.pc.click_pacer import ClickPacer
from uniover_agent.core.pc.clock_offset import ClockOffset
from uniover_agent.core.pc.direct import (
    PC_RTC_CAPABILITY,
    RECONCILE_CAPABILITY,
    RTC_TYPES,
    TV_RTC_CAPABILITY,
    PcDirectService,
)
from uniover_agent.core.pc.direct_offers import pc_rtc_handlers
from uniover_agent.core.pc.direct_types import DirectSettings, TvCounts
from uniover_agent.core.pc.handlers import (
    PC_CLICK_V2_CAPABILITY,
    PC_CONTROL_CAPABILITY,
    PC_HIBERNATE_CAPABILITY,
    PC_KEY_V2_CAPABILITY,
    PC_MOUSE_CAPABILITY,
    PC_POWER_CANCEL_CAPABILITY,
    PC_POWER_V2_CAPABILITY,
    PC_TEXT_V2_CAPABILITY,
    PC_TEXT_V3_CAPABILITY,
    PC_VOLUME_CAPABILITY,
    PC_ZOOM_CAPABILITY,
    UNKNOWN_APP,
    UNSUPPORTED,
    pc_app_launch_handler,
    pc_apps_announcer,
    pc_click_handler,
    pc_click_v2_handler,
    pc_handlers,
    pc_key_handler,
    pc_pointer_handler,
    pc_power_handler,
    pc_zoom_handler,
)
from uniover_agent.core.pc.replies import (
    PC_CLIPBOARD_CAPABILITY,
    PC_MEDIA_STATE_CAPABILITY,
    pc_clipboard_query_handler,
    pc_clipboard_set_handler,
    pc_media_query_handler,
)
from uniover_agent.core.pc.tv_bridge import TvDirectBridge
from uniover_agent.core.pc.use import PcUseTracker
from uniover_agent.core.pc.volume import PcVolumeAnnouncer, pc_volume_handler, volume_after_hello

__all__ = [
    "PC_CLICK_V2_CAPABILITY",
    "PC_CLIPBOARD_CAPABILITY",
    "PC_CONTROL_CAPABILITY",
    "PC_HIBERNATE_CAPABILITY",
    "PC_KEY_V2_CAPABILITY",
    "PC_MEDIA_STATE_CAPABILITY",
    "PC_MOUSE_CAPABILITY",
    "PC_POWER_CANCEL_CAPABILITY",
    "PC_POWER_V2_CAPABILITY",
    "PC_RTC_CAPABILITY",
    "PC_TEXT_V2_CAPABILITY",
    "PC_TEXT_V3_CAPABILITY",
    "PC_VOLUME_CAPABILITY",
    "PC_ZOOM_CAPABILITY",
    "RECONCILE_CAPABILITY",
    "RTC_TYPES",
    "TV_RTC_CAPABILITY",
    "UNKNOWN_APP",
    "UNSUPPORTED",
    "ClickPacer",
    "ClockOffset",
    "DirectSettings",
    "PcApp",
    "PcDirectService",
    "PcUseTracker",
    "PcVolumeAnnouncer",
    "TvCounts",
    "TvDirectBridge",
    "parse_favorites",
    "pc_app_launch_handler",
    "pc_apps_announcer",
    "pc_click_handler",
    "pc_click_v2_handler",
    "pc_clipboard_query_handler",
    "pc_clipboard_set_handler",
    "pc_handlers",
    "pc_key_handler",
    "pc_media_query_handler",
    "pc_pointer_handler",
    "pc_power_handler",
    "pc_rtc_handlers",
    "pc_volume_handler",
    "pc_zoom_handler",
    "slugify",
    "volume_after_hello",
]
