"""Montagem das mensagens que o agente envia: sempre validadas pelo portão antes de sair."""

import json
import uuid
from datetime import UTC, datetime

import pytest

from uniover_agent.adapters.fakes import FakeClock
from uniover_agent.core.domain import TvState
from uniover_agent.core.envelope_gate import EnvelopeGate
from uniover_agent.core.envelopes import EnvelopeFactory, serialized_size
from uniover_agent.ports import AppIcon, Clock
from uniover_agent.ports.diagnostics import DiagnosticEvent
from uniover_agent.ports.pc_media import NowPlaying

# UUIDs fixos para testes (válidos segundo RFC 4122)
CORR_ID = "018f0a1e-7b3c-4d2e-9f1a-2b3c4d5e6f7a"
REQ_ID = "018f0a1e-7b3c-4d2e-9f1a-2b3c4d5e6f7b"
SESSION_ID = "018f0a1e-7b3c-4d2e-9f1a-2b3c4d5e6f7c"
COUNTDOWN_ID = "018f0a1e-7b3c-4d2e-9f1a-2b3c4d5e6f7d"
INSTANCE_ID = "018f0a1e-7b3c-4d2e-9f1a-2b3c4d5e6f7e"
# SHA de 40 caracteres hexadecimais
SHA40 = "0" * 40
# Ticket: duas partes base64url separadas por UM ponto
# (padrão: ^[A-Za-z0-9_-]{16,900}\.[A-Za-z0-9_-]{43}$)
# Formato igual ao teste que funciona: primeira parte 25 chars, segunda parte 43 chars
TICKET = "eyJ2IjoxLCJzaWQiOiJ4In0.q3Vx9Zk2mP7sT1wY4bN8cR5dF6gH0jLaZ9xKpQwErT1"
# failedSteps padrão: ^[a-z][a-z-]*(:[A-Za-z][A-Za-z0-9_]*([.][A-Za-z][A-Za-z0-9_]*)+)?$
# Exemplo válido: "cleanup:com.app3"
FAILED_STEP = "cleanup:com.app3"
# TV discovery id padrão: ^[A-Za-z0-9_-]{8,64}$ (mínimo 8 chars)
TV_ID_1 = "tv_00001"
TV_ID_2 = "tv_00002"


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock(fixed=datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC))


@pytest.fixture
def envelopes(clock: Clock) -> EnvelopeFactory:
    gate = EnvelopeGate("test-agent")
    return EnvelopeFactory("test-agent", gate, clock)


class TestSerializedSize:
    """Tamanho serializado da mensagem no fio."""

    def test_json_compact(self) -> None:
        envelope = {"v": 1, "type": "test", "body": {}}
        size = serialized_size(envelope)
        # JSON compacto sem espaços
        expected = len(
            json.dumps(envelope, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )
        assert size == expected

    def test_unicode_content(self) -> None:
        envelope = {"v": 1, "type": "test", "body": {"text": "ação"}}
        size = serialized_size(envelope)
        assert size > 0


class TestEnvelopeFactory:
    """Fábrica de envelopes para o agente."""

    def test_hello_minimal(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.hello("1.0.0", ["tv.remote", "pc.control.v1"])
        assert msg["v"] == 1
        assert msg["type"] == "agent.hello.v1"
        assert msg["source"] == "agent:test-agent"
        assert msg["target"] == "api"
        assert msg["body"]["agentVersion"] == "1.0.0"
        assert msg["body"]["capabilities"] == ["tv.remote", "pc.control.v1"]
        assert "uptimeSeconds" not in msg["body"]
        assert "ts" in msg
        assert msg["correlationId"] is None

    def test_hello_with_optional_fields(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.hello(
            "1.0.0",
            ["tv.remote"],
            os_description="Windows 11",
            tv=("android", "192.168.1.10"),
            update={"outcome": "up_to_date"},
            instance_id=INSTANCE_ID,
            handover=True,
            pc_mouse={"acceleration": True, "speed": 10},
            uptime_seconds=5400,
        )
        body = msg["body"]
        assert body["os"] == "Windows 11"
        assert body["tv"] == {"kind": "android", "host": "192.168.1.10"}
        assert body["update"] == {"outcome": "up_to_date"}
        assert body["instanceId"] == INSTANCE_ID
        assert body["handover"] is True
        assert body["pcMouse"] == {"acceleration": True, "speed": 10}
        assert body["uptimeSeconds"] == 5400

    def test_agent_update_status(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.agent_update_status({"outcome": "updated", "latestSha": SHA40})
        assert msg["type"] == "agent.update.status.v1"
        assert msg["body"]["outcome"] == "updated"
        assert msg["body"]["latestSha"] == SHA40

    def test_agent_diagnostics(self, envelopes: EnvelopeFactory) -> None:
        events = [
            DiagnosticEvent(CORR_ID, "2026-01-01T12:00:00Z", "startup", "info", "agente iniciado"),
            DiagnosticEvent(
                REQ_ID,
                "2026-01-01T12:01:00Z",
                "connection",
                "warn",
                "reconectando",
                component="ws",
                count=3,
            ),
        ]
        msg = envelopes.agent_diagnostics(events)
        assert msg["type"] == "agent.diagnostics.v1"
        assert len(msg["body"]["events"]) == 2
        assert msg["body"]["events"][0]["kind"] == "startup"
        assert msg["body"]["events"][1]["count"] == 3

    def test_agent_logs(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.agent_logs(REQ_ID, CORR_ID, "linha 1\nlinha 2", 2, truncated=False)
        assert msg["type"] == "agent.logs.v1"
        assert msg["body"]["requestId"] == REQ_ID
        assert msg["body"]["text"] == "linha 1\nlinha 2"
        assert msg["body"]["lines"] == 2
        assert msg["body"]["truncated"] is False

    def test_keepalive_without_lag(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.keepalive()
        assert msg["type"] == "agent.keepalive.v1"
        assert msg["body"] == {}

    def test_keepalive_with_lag(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.keepalive(loop_lag_ms=50)
        assert msg["body"]["loopLagMs"] == 50

    def test_result_ok(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.result(CORR_ID, ok=True)
        assert msg["type"] == "command.result.v1"
        assert msg["correlationId"] == CORR_ID
        assert msg["body"]["ok"] is True
        assert "error" not in msg["body"]

    def test_result_ok_with_notice(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.result(CORR_ID, ok=True, notice="tudo certo")
        assert msg["body"]["notice"] == "tudo certo"

    def test_result_failed(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.result(CORR_ID, ok=False, code="tv_unreachable", message="TV não responde")
        assert msg["body"]["ok"] is False
        assert msg["body"]["error"]["code"] == "tv_unreachable"
        assert msg["body"]["error"]["message"] == "TV não responde"

    def test_result_failed_default_code(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.result(CORR_ID, ok=False, message="falha genérica")
        assert msg["body"]["error"]["code"] == "failed"

    def test_tv_state_basic(self, envelopes: EnvelopeFactory) -> None:
        state = TvState(power="on", volume=50, app="netflix", connection="hot")
        msg = envelopes.tv_state(state)
        assert msg["type"] == "tv.state.v1"
        assert msg["body"]["power"] == "on"
        assert msg["body"]["volume"] == 50
        assert msg["body"]["app"] == "netflix"
        assert msg["body"]["connection"] == "hot"

    def test_tv_state_with_wire_connection(self, envelopes: EnvelopeFactory) -> None:
        state = TvState(power="on", volume=50, app=None, connection="hot")
        msg = envelopes.tv_state(state, connection="waking")
        assert msg["body"]["connection"] == "waking"

    def test_tv_state_with_adb_permission(self, envelopes: EnvelopeFactory) -> None:
        state = TvState(power="on", volume=50, app=None, connection="hot")
        msg = envelopes.tv_state(
            state, adb_permission="granted", adb_permission_reason="user_approved"
        )
        assert msg["body"]["adbPermission"] == "granted"
        assert msg["body"]["adbPermissionReason"] == "user_approved"

    def test_tv_state_with_wake_hints(self, envelopes: EnvelopeFactory) -> None:
        state = TvState(power="off", volume=None, app=None, connection="disconnected")
        msg = envelopes.tv_state(state, wake_hints=["screenless_off", "replug"])
        assert msg["body"]["wakeHints"] == ["screenless_off", "replug"]

    def test_tv_state_with_mode(self, envelopes: EnvelopeFactory) -> None:
        state = TvState(power="off", volume=None, app=None, connection="disconnected", mode="sleep")
        msg = envelopes.tv_state(state)
        assert msg["body"]["mode"] == "sleep"

    def test_tv_apps_v1(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.tv_apps(
            [("com.netflix", "Netflix"), ("com.youtube", "YouTube")], correlation_id=CORR_ID
        )
        assert msg["type"] == "tv.apps.v1"
        assert msg["correlationId"] == CORR_ID
        assert len(msg["body"]["apps"]) == 2
        assert msg["body"]["apps"][0]["package"] == "com.netflix"
        assert msg["body"]["apps"][0]["label"] == "Netflix"

    def test_tv_apps_v2_with_icons(self, envelopes: EnvelopeFactory) -> None:
        icon = AppIcon(mime="image/png", data=b"fake-png-data")
        msg = envelopes.tv_apps_v2(
            [("com.netflix", "Netflix", icon), ("com.youtube", "YouTube", None)]
        )
        assert msg["type"] == "tv.apps.v2"
        assert len(msg["body"]["apps"]) == 2
        assert "icon" in msg["body"]["apps"][0]
        assert msg["body"]["apps"][0]["icon"]["mime"] == "image/png"
        assert "icon" not in msg["body"]["apps"][1]

    def test_tv_cleanup_result(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.tv_cleanup_result(
            request_id=REQ_ID,
            correlation_id=CORR_ID,
            closed_apps=3,
            closed_packages=["com.app1", "com.app2"],
            memory_before_mb=500,
            memory_after_mb=300,
            freed_mb=200,
            failed_steps=[FAILED_STEP],
            kind="deep",
            trigger="schedule",
            result="completed",
            reason="limpeza_agendada",
            duration_ms=1500,
            background_processes=5,
            session_open_ms=30000,
        )
        assert msg["type"] == "tv.cleanup.result.v1"
        body = msg["body"]
        assert body["requestId"] == REQ_ID
        assert body["closedApps"] == 3
        assert body["closedPackages"] == ["com.app1", "com.app2"]
        assert body["memoryBeforeMb"] == 500
        assert body["memoryAfterMb"] == 300
        assert body["freedMb"] == 200
        assert body["failedSteps"] == [FAILED_STEP]
        assert body["kind"] == "deep"
        assert body["trigger"] == "schedule"
        assert body["result"] == "completed"
        assert body["reason"] == "limpeza_agendada"
        assert body["durationMs"] == 1500
        assert body["backgroundProcesses"] == 5
        assert body["sessionOpenMs"] == 30000

    def test_tv_livre_state(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.tv_livre_state(
            request_id=REQ_ID,
            correlation_id=CORR_ID,
            supported=True,
            sdk=33,
            installed=True,
            version="1.2.3",
            is_home=True,
            factory_launcher="com.tv.launcher",
            disabled_packages=["com.bloat"],
            apps=[("com.tvlivre", True, False)],
            launcher_level=2,
            apply_deferred=True,
            published_version="1.2.4",
        )
        assert msg["type"] == "tv.livre.state.v1"
        body = msg["body"]
        assert body["requestId"] == REQ_ID
        assert body["supported"] is True
        assert body["sdk"] == 33
        assert body["installed"] is True
        assert body["version"] == "1.2.3"
        assert body["isHome"] is True
        assert body["factoryLauncher"] == "com.tv.launcher"
        assert body["disabledPackages"] == ["com.bloat"]
        assert body["apps"][0]["package"] == "com.tvlivre"
        assert body["apps"][0]["factory"] is True
        assert body["apps"][0]["disabled"] is False
        assert body["launcherLevel"] == 2
        assert body["applyDeferred"] is True
        assert body["publishedVersion"] == "1.2.4"

    def test_tv_watchdog(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.tv_watchdog(
            "repair_started", "warn", "serviço reiniciado", 3, at="2026-01-01T12:00:00Z"
        )
        assert msg["type"] == "tv.watchdog.v1"
        assert msg["body"]["kind"] == "repair_started"
        assert msg["body"]["severity"] == "warn"
        assert msg["body"]["detail"] == "serviço reiniciado"
        assert msg["body"]["attempts"] == 3
        assert msg["body"]["at"] == "2026-01-01T12:00:00Z"

    def test_tv_permission(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.tv_permission("granted")
        assert msg["type"] == "tv.permission.v1"
        assert msg["body"]["state"] == "granted"
        assert "at" in msg["body"]

    def test_tv_discovery(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.tv_discovery(
            REQ_ID,
            CORR_ID,
            [
                {"id": TV_ID_1, "kind": "android", "name": "Sala", "controlled": True},
                {"id": TV_ID_2, "kind": "samsung", "name": "Quarto", "controlled": False},
            ],
        )
        assert msg["type"] == "tv.discovery.v1"
        assert msg["body"]["requestId"] == REQ_ID
        assert len(msg["body"]["tvs"]) == 2
        assert msg["body"]["tvs"][0]["id"] == TV_ID_1
        assert msg["body"]["tvs"][0]["kind"] == "android"
        assert msg["body"]["tvs"][1]["id"] == TV_ID_2
        assert msg["body"]["tvs"][1]["kind"] == "samsung"

    def test_pc_apps(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_apps([("notepad", "Bloco de Notas"), ("calc", "Calculadora")])
        assert msg["type"] == "pc.apps.v1"
        assert msg["body"]["apps"][0]["id"] == "notepad"
        assert msg["body"]["apps"][0]["label"] == "Bloco de Notas"

    def test_pc_volume_state(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_volume_state(75, False)
        assert msg["type"] == "pc.volume.state.v1"
        assert msg["body"]["level"] == 75
        assert msg["body"]["muted"] is False

    def test_pc_media_state(self, envelopes: EnvelopeFactory) -> None:
        playing = NowPlaying(status="playing", title="Música", artist="Artista", app="Spotify")
        msg = envelopes.pc_media_state(playing, CORR_ID)
        assert msg["type"] == "pc.media.state.v1"
        assert msg["correlationId"] == CORR_ID
        assert msg["body"]["status"] == "playing"
        assert msg["body"]["title"] == "Música"
        assert msg["body"]["artist"] == "Artista"
        assert msg["body"]["app"] == "Spotify"

    def test_pc_clipboard(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_clipboard("texto copiado", CORR_ID)
        assert msg["type"] == "pc.clipboard.v1"
        assert msg["correlationId"] == CORR_ID
        assert msg["body"]["text"] == "texto copiado"

    def test_pc_device_state(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_device_state("device-123", "approved")
        assert msg["type"] == "pc.device.state.v1"
        assert msg["body"]["deviceId"] == "device-123"
        assert msg["body"]["state"] == "approved"

    def test_pc_power_outcome(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_power_outcome(
            COUNTDOWN_ID, "SHUTDOWN", "refused", 123, "2026-01-01T12:00:00Z"
        )
        assert msg["type"] == "pc.power.outcome.v1"
        assert msg["body"]["countdownId"] == COUNTDOWN_ID
        assert msg["body"]["action"] == "SHUTDOWN"
        assert msg["body"]["outcome"] == "refused"
        assert msg["body"]["code"] == 123
        assert msg["body"]["at"] == "2026-01-01T12:00:00Z"

    def test_pc_rtc_answer(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_rtc_answer(SESSION_ID, "sdp-data", CORR_ID)
        assert msg["type"] == "pc.rtc.answer.v1"
        assert msg["correlationId"] == CORR_ID
        assert msg["body"]["sessionId"] == SESSION_ID
        assert msg["body"]["sdp"] == "sdp-data"

    def test_pc_rtc_closed(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_rtc_closed(SESSION_ID, "idle", tv_keys=10, tv_texts=5)
        assert msg["type"] == "pc.rtc.closed.v1"
        assert msg["body"]["sessionId"] == SESSION_ID
        assert msg["body"]["reason"] == "idle"
        assert msg["body"]["tvKeys"] == 10
        assert msg["body"]["tvTexts"] == 5

    def test_pc_rtc_closed_without_tv_scope(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_rtc_closed(SESSION_ID, "idle")
        assert "tvKeys" not in msg["body"]
        assert "tvTexts" not in msg["body"]

    def test_pc_rtc_reconcile(self, envelopes: EnvelopeFactory) -> None:
        msg = envelopes.pc_rtc_reconcile(SESSION_ID, TICKET)
        assert msg["type"] == "pc.rtc.reconcile.v1"
        assert msg["body"]["sessions"][0]["sessionId"] == SESSION_ID
        assert msg["body"]["sessions"][0]["ticket"] == TICKET

    def test_utc_now_format(self, envelopes: EnvelopeFactory, clock: FakeClock) -> None:
        # Verifica se o timestamp tem formato UTC com Z
        msg = envelopes.keepalive()
        ts = msg["ts"]
        assert ts.endswith("Z")
        assert "T" in ts
        # Verifica milissegundos
        assert "." in ts.split("T")[1].split("Z")[0]

    def test_uuid_v7_generated(self, envelopes: EnvelopeFactory) -> None:
        msg1 = envelopes.keepalive()
        msg2 = envelopes.keepalive()
        # Cada mensagem deve ter ID único
        assert msg1["id"] != msg2["id"]
        # Deve ser UUID válido
        uuid.UUID(msg1["id"])
        uuid.UUID(msg2["id"])
