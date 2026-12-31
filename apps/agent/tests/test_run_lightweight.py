"""O `run` carrega na partida só o que toda partida usa.

O resto entra em segundo plano logo depois (o que a primeira tecla precisa) ou no uso. As
conferências rodam num interpretador novo: os testes já importaram quase tudo neste.
"""

import sys
from pathlib import Path

import pytest

from tests.support_light_start import NOT_AT_RUN_START, loaded_modules
from uniover_agent.contracts.registry import MESSAGE_MODELS
from uniover_agent.core import envelope_gate
from uniover_agent.core.envelope_gate import EnvelopeGate

# A saída do interpretador novo tem de chegar inteira: a thread que a lê não pode cair.
pytestmark = pytest.mark.filterwarnings("error::pytest.PytestUnhandledThreadExceptionWarning")

# O comando `run` de verdade, com a sessão da TV montada, até a hora de conectar à API.
_RUN = """
import json, os, sys
os.environ.update(
    UNIOVER_AGENT_ID="pc-teste",
    UNIOVER_ALLOW_INSECURE="1",
    UNIOVER_ANDROID_TOOLS_DOWNLOAD="0",
    UNIOVER_API_URL="http://127.0.0.1:9",
    UNIOVER_TV_HOST="192.0.2.9",
)

class Secrets:
    def get(self, key): return "token"
    def set(self, key, value): pass
    def delete(self, key): pass

from uniover_agent.composition import connection

async def connect(_supervisor):
    print(json.dumps(START), flush=True)
    os._exit(0)

# O retrato é de antes da carga em segundo plano, que começa junto com a conexão.
START = []
build_tv = connection.build_tv
def built(*args, **kwargs):
    setup = build_tv(*args, **kwargs)
    assert setup is not None
    START.extend(sorted(sys.modules))
    return setup

connection.build_tv = built
connection.ConnectionSupervisor.run = connect
from uniover_agent.main import main
sys.exit(main(["run"], secrets=Secrets()))
"""

# O mesmo `run`, já conectando: espera a carga em segundo plano que ele mesmo começou.
_RUN_CONNECTING = _RUN.replace(
    "    print(json.dumps(START), flush=True)",
    """    import asyncio
    for _ in range(600):
        if envelope_gate.message_model.cache_info().currsize == len(envelope_gate.FIRST_USE_TYPES):
            break
        await asyncio.sleep(0.05)
    print(json.dumps(sorted(sys.modules)), flush=True)""",
).replace(
    "from uniover_agent.composition import connection",
    "from uniover_agent.composition import connection\n"
    "from uniover_agent.core import envelope_gate",
)


def test_the_start_of_run_does_not_load_what_only_some_commands_use(tmp_path: Path) -> None:
    loaded = loaded_modules(_RUN, tmp_path)
    assert "uniover_agent.composition.connection" in loaded
    assert [name for name in NOT_AT_RUN_START if name in loaded] == []


def test_the_models_of_the_first_commands_are_loaded_in_the_background(tmp_path: Path) -> None:
    loaded = loaded_modules(_RUN_CONNECTING, tmp_path)
    expected = {MESSAGE_MODELS[name].__module__ for name in envelope_gate.FIRST_USE_TYPES}
    assert expected <= loaded
    assert "uniover_agent.contracts.registry" not in loaded


def test_every_message_type_finds_its_own_model() -> None:
    gate = EnvelopeGate("pc-teste")
    assert gate._by_type.keys() == MESSAGE_MODELS.keys()
    for message_type, model in MESSAGE_MODELS.items():
        assert envelope_gate.message_model(message_type) is model


def test_a_model_that_does_not_load_only_warns(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setitem(sys.modules, "uniover_agent.contracts.tv_key_v1", None)
    envelope_gate.message_model.cache_clear()
    try:
        envelope_gate.warm_up_models()
    finally:
        envelope_gate.message_model.cache_clear()
    assert "segundo plano" in caplog.text
