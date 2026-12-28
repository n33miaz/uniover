"""Adaptador do Remote v2: o mapa de teclas do contrato para os códigos do Android."""

import typing
from typing import Any

from androidtvremote2.remotemessage_pb2 import RemoteKeyCode

from uniover_agent.adapters.tv_remote_v2 import DIRECTIONS, KEY_CODES, volume_percent
from uniover_agent.contracts.tv_key_v1 import TvKeyV1BodyKey
from uniover_agent.contracts.tv_key_v2 import TvKeyV2BodyKey


def contract_keys(model: type[Any]) -> tuple[str, ...]:
    """As teclas do enum do contrato, lidas do `Literal` gerado (nada copiado à mão)."""
    return typing.get_args(model.model_fields["root"].annotation)


def test_every_contract_key_has_an_android_keycode_the_library_knows() -> None:
    keys = set(contract_keys(TvKeyV2BodyKey)) | set(contract_keys(TvKeyV1BodyKey))
    assert len(contract_keys(TvKeyV2BodyKey)) == 28
    assert keys == set(KEY_CODES)
    for key in keys:
        # `Value` levanta ValueError se a biblioteca não conhecer o nome.
        assert RemoteKeyCode.Value(KEY_CODES[key]) > 0


def test_mapping_spot_checks() -> None:
    assert KEY_CODES["UP"] == "KEYCODE_DPAD_UP"
    assert KEY_CODES["OK"] == "KEYCODE_DPAD_CENTER"
    assert KEY_CODES["MUTE"] == "KEYCODE_VOLUME_MUTE"
    assert KEY_CODES["NUM_7"] == "KEYCODE_7"
    assert KEY_CODES["INPUT"] == "KEYCODE_TV_INPUT"
    assert DIRECTIONS == {"SHORT", "START_LONG", "END_LONG"}


def test_volume_percent_converts_the_tvs_scale() -> None:
    assert volume_percent({"level": 15, "max": 30, "muted": False}) == 50
    assert volume_percent({"level": 0, "max": 100, "muted": True}) == 0
    assert volume_percent({"level": 400, "max": 100, "muted": False}) == 100
    assert volume_percent({"level": 5, "max": 0, "muted": False}) is None
