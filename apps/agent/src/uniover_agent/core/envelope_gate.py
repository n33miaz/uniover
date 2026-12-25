"""Portão de entrada e de saída: nada é executado nem enviado sem passar pelo esquema."""

import importlib
import json
import logging
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from importlib import resources
from typing import Any, Final

from jsonschema import Draft202012Validator, FormatChecker
from jsonschema.exceptions import ValidationError as SchemaError
from pydantic import BaseModel
from pydantic import ValidationError as ModelError
from referencing import Registry, Resource

from uniover_agent.core.domain import Command

_log = logging.getLogger(__name__)

_ENVELOPE_FILE = "envelope.schema.json"
_SCHEMA_SUFFIX = ".schema.json"
# As referências do contrato: às definições do envelope, de dentro dele ou de uma mensagem.
_DEFINITION = "#/$defs/"
_ENVELOPE_DEFINITION = f"../{_ENVELOPE_FILE}{_DEFINITION}"
_MAX_REPORTED_PATHS = 5
_UUID_TEXT_LENGTH = 36
# Os campos do corpo que identificam sessões do canal direto (um id ou uma lista deles).
_SESSION_FIELDS = ("sessionId", "parentSessionId", "sessionIds")
# O que chega primeiro de quem abre o controle. Os modelos destes tipos entram em segundo plano
# logo depois da partida (`warm_up_models`): a primeira tecla não espera a carga. Os demais entram
# no primeiro uso (poucos milissegundos cada).
FIRST_USE_TYPES: Final = (
    "tv.key.v1",
    "tv.key.v2",
    "tv.key.v3",
    "tv.text.v1",
    "tv.wake.v1",
    "tv.presence.v1",
    "tv.app.launch.v1",
    "pc.key.v1",
    "pc.key.v2",
    "pc.pointer.v1",
    "pc.pointer.abs.v1",
    "pc.pointer.zoom.v1",
    "pc.click.v1",
    "pc.click.v2",
    "pc.tap.v1",
    "pc.text.v1",
    "pc.text.v2",
    "pc.text.v3",
    "pc.media.v1",
    "pc.media.query.v1",
    "pc.volume.v1",
    "pc.rtc.offer.v1",
    "pc.rtc.candidate.v1",
    "pc.rtc.reconcile.v1",
    "pc.rtc.extend.v1",
    "pc.rtc.close.v1",
    "api.keepalive.v1",
    "api.restart.v1",
    "agent.handover.accepted.v1",
)


@dataclass(frozen=True, slots=True)
class Accepted:
    """Mensagem válida: o comando para o núcleo e o modelo tipado do contrato."""

    command: Command
    message: BaseModel


@dataclass(frozen=True, slots=True)
class Rejected:
    """Mensagem recusada. `reason` é um código estável e `detail` só traz caminhos de campo.

    Nunca carrega o corpo recebido: o que chega da rede não é confiável e pode conter segredo.
    """

    reason: str
    detail: str = ""
    message_type: str | None = None
    # `id` do envelope recusado, quando é um UUID válido: a API espera a resposta com este valor.
    reply_to: str | None = None


GateResult = Accepted | Rejected


class _Refusal(Exception):  # noqa: N818 - uso interno, vira `Rejected` na borda do portão
    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(reason)
        self.reason = reason
        self.detail = detail


def _load_schemas() -> dict[str, Mapping[str, Any]]:
    """Lê as cópias dos esquemas empacotadas em `contracts/schemas/` (arquivo -> conteúdo)."""
    root = resources.files("uniover_agent.contracts") / "schemas"
    schemas: dict[str, Mapping[str, Any]] = {
        _ENVELOPE_FILE: json.loads((root / _ENVELOPE_FILE).read_text(encoding="utf-8"))
    }
    for entry in (root / "messages").iterdir():
        if entry.name.endswith(_SCHEMA_SUFFIX):
            schemas[entry.name] = json.loads(entry.read_text(encoding="utf-8"))
    return schemas


def _resolved(node: Any, definitions: Mapping[str, Any], prefix: str) -> Any:
    """O esquema com cada `$ref` às definições do envelope trocado pela própria definição.

    As regras são as mesmas; sem isto o `jsonschema` resolve cada referência de novo em toda
    mensagem, e isso custa mais que a conferência. `prefix` é como este esquema chama as definições;
    uma referência de outra forma fica como está (o registro a resolve)."""
    if isinstance(node, list):
        return [_resolved(item, definitions, prefix) for item in node]
    if not isinstance(node, Mapping):
        return node
    ref = node.get("$ref")
    if len(node) == 1 and isinstance(ref, str) and ref.startswith(prefix):
        name = ref.removeprefix(prefix)
        if name in definitions:
            return _resolved(definitions[name], definitions, _DEFINITION)
    return {key: _resolved(value, definitions, prefix) for key, value in node.items()}


@cache
def message_model(message_type: str) -> type[BaseModel]:
    """O modelo tipado de `message_type`, carregado só quando pedido.

    Vale o mesmo que `contracts.registry.MESSAGE_MODELS[message_type]`, sem carregar os modelos de
    todos os tipos: `pc.key.v2` é `PcKeyV2Message`, em `contracts/pc_key_v2.py`."""
    parts = message_type.split(".")
    module = importlib.import_module(f"uniover_agent.contracts.{'_'.join(parts)}")
    model: type[BaseModel] = getattr(module, "".join(map(str.capitalize, parts)) + "Message")
    return model


def warm_up_models() -> None:
    """Carrega os modelos de `FIRST_USE_TYPES` (roda numa thread, fora dos laços)."""
    for message_type in FIRST_USE_TYPES:
        try:
            message_model(message_type)
        except Exception:
            _log.warning(
                "não consegui carregar em segundo plano o modelo de %s; tento de novo no uso",
                message_type,
                exc_info=True,
            )


def _paths(error: SchemaError) -> list[str]:
    """Caminhos de campo dos erros, sem os valores: o valor recebido nunca entra no registro."""
    if error.context:
        leaves = [leaf for sub in error.context for leaf in _paths(sub)]
        if leaves:
            return leaves
    path = ".".join(str(part) for part in error.absolute_path) or "(raiz)"
    return [f"{path}: {error.validator}"]


def _describe(errors: list[SchemaError]) -> str:
    seen: list[str] = []
    for error in errors:
        for item in _paths(error):
            if item not in seen:
                seen.append(item)
    return "; ".join(seen[:_MAX_REPORTED_PATHS])


def _as_uuid(value: object) -> str | None:
    if not isinstance(value, str) or len(value) != _UUID_TEXT_LENGTH:
        return None
    try:
        return str(uuid.UUID(value))
    except ValueError:
        return None


def _with_canonical_sessions(body: dict[str, Any]) -> dict[str, Any]:
    """O corpo com os ids de sessão em uma forma só: o núcleo os compara como texto, e o mesmo UUID
    em maiúsculas seria outra sessão. A API os lê como UUID e aceita esta forma de volta."""

    def canonical(value: object) -> object:
        if isinstance(value, list):
            return [canonical(item) for item in value]
        return _as_uuid(value) or value

    return {
        name: canonical(value) if name in _SESSION_FIELDS else value for name, value in body.items()
    }


def _location(error: SchemaError) -> list[str]:
    return [str(part) for part in error.absolute_path]


class EnvelopeGate:
    """Valida mensagens recebidas (e as que o agente monta) contra o JSON Schema do contrato.

    Os modelos pydantic gerados não reproduzem o `if/then/else` de `command.result.v1`, por isso o
    esquema é a autoridade (`jsonschema`); o modelo tipado vem depois, como segunda barreira.
    """

    def __init__(self, agent_id: str) -> None:
        self._agent_id = agent_id
        schemas = _load_schemas()
        # Os `$ref` relativos dos esquemas (`../envelope.schema.json#/...`) resolvem pelo `$id`.
        registry: Registry[Any] = Registry().with_resources(
            [(schema["$id"], Resource.from_contents(schema)) for schema in schemas.values()]
        )
        checker = FormatChecker()
        definitions = schemas[_ENVELOPE_FILE]["$defs"]
        self._envelope = Draft202012Validator(
            _resolved(schemas[_ENVELOPE_FILE], definitions, _DEFINITION),
            registry=registry,
            format_checker=checker,
        )
        self._by_type = {
            name.removesuffix(_SCHEMA_SUFFIX): Draft202012Validator(
                _resolved(schema, definitions, _ENVELOPE_DEFINITION),
                registry=registry,
                format_checker=checker,
            )
            for name, schema in schemas.items()
            if name != _ENVELOPE_FILE
        }

    def check_inbound(self, raw: str | bytes) -> GateResult:
        """Valida uma mensagem crua vinda da API; só `Accepted` pode chegar ao `HandleCommand`."""
        context: dict[str, str | None] = {"type": None, "reply_to": None}
        try:
            return self._inspect(raw, context)
        except _Refusal as refusal:
            return Rejected(refusal.reason, refusal.detail, context["type"], context["reply_to"])

    def _inspect(self, raw: str | bytes, context: dict[str, str | None]) -> Accepted:
        if isinstance(raw, bytes):
            raise _Refusal("quadro_binario", "só texto JSON é aceito")
        try:
            data = json.loads(raw)
        except ValueError, RecursionError:
            raise _Refusal("json_invalido") from None
        if not isinstance(data, dict):
            raise _Refusal("json_invalido", "a raiz precisa ser um objeto")

        raw_type = data.get("type")
        message_type = raw_type if isinstance(raw_type, str) else None
        context["type"] = message_type
        context["reply_to"] = _as_uuid(data.get("id"))

        if "v" in data and data["v"] != 1:
            raise _Refusal("versao_nao_suportada")
        errors = sorted(self._envelope.iter_errors(data), key=_location)
        if errors:
            raise _Refusal("fora_do_contrato", _describe(errors))
        if message_type is None or message_type not in self._by_type:
            raise _Refusal("tipo_desconhecido")
        errors = sorted(self._by_type[message_type].iter_errors(data), key=_location)
        if errors:
            raise _Refusal("fora_do_contrato", _describe(errors))
        try:
            model = message_model(message_type).model_validate(data)
        except ModelError as exc:
            paths = "; ".join(".".join(str(p) for p in e["loc"]) for e in exc.errors())
            raise _Refusal("fora_do_contrato", paths[:200]) from None

        # Só a API manda comandos, e só para este agente: impede desvio de rota ou de identidade.
        if data["source"] != "api":
            raise _Refusal("origem_invalida")
        if data["target"] != f"agent:{self._agent_id}":
            raise _Refusal("destino_invalido")

        command = Command(
            id=data["id"],
            type=message_type,
            body=_with_canonical_sessions(data["body"]),
            correlation_id=data["correlationId"],
            sent_at=data["ts"],
            operation_id=data.get("operationId"),
            device_id=data.get("deviceId"),
            device_name=data.get("deviceName"),
        )
        return Accepted(command, model)

    def check_outbound(self, message: Mapping[str, Any]) -> None:
        """Valida uma mensagem do agente antes de enviar; falha aqui é erro de programação."""
        message_type = message.get("type")
        validator = self._by_type.get(message_type) if isinstance(message_type, str) else None
        if validator is None:
            raise ValueError(f"tipo de mensagem de saída desconhecido: {message_type!r}")
        errors = list(self._envelope.iter_errors(message)) + list(validator.iter_errors(message))
        if errors:
            raise ValueError(f"mensagem de saída fora do contrato: {_describe(errors)}")
