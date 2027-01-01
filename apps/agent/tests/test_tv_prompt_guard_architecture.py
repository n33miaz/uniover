"""Só um punhado de funções do agente pode abrir o que faz a TV mostrar um aviso.

Varre o código de `src` (AST) e exige que cada ponto que abre um aviso esteja numa lista fechada:
quem chama outra coisa, ou chama de outro lugar, quebra este teste e precisa passar pela guarda
(`PromptGuard`, concessão do celular na tela de espera) e entrar na lista de propósito."""

import ast
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src" / "uniover_agent"

# Cada regra: o que abre o aviso e as funções (arquivo, nome qualificado) onde pode aparecer.
OPEN_ON_CLIENT = "abre o WebSocket da Samsung (`client.open`)"
BUILD_SAMSUNG = "cria um cliente Samsung (`SamsungTVWS`)"
START_PAIRING = "inicia o pareamento da Android TV (`async_start_pairing`)"
ADB_CONNECT = "`adb connect` (aviso de depuração USB)"

ALLOWED: dict[str, frozenset[tuple[str, str]]] = {
    OPEN_ON_CLIENT: frozenset(
        {
            ("adapters/tv_samsung.py", "SamsungTvDriver.connect"),
            ("adapters/tv_samsung_pairing.py", "pair_samsung_tv"),
            # O canal das entradas: só com o controle já aceito, e uma recusa nunca é repetida.
            ("adapters/tv_samsung_inputs.py", "SamsungInputs._exchange"),
            # A permissão do celular (ADR 0062): uma abertura só, por entrega que a pessoa digitou,
            # fechada se a TV não aceita na hora. Nada a repete.
            ("adapters/tv_samsung_proof.py", "prove_phone_permission"),
        }
    ),
    BUILD_SAMSUNG: frozenset(
        {
            ("adapters/tv_samsung.py", "_default_factory"),
            ("adapters/tv_samsung_pairing.py", "_pairing_factory"),
            ("adapters/tv_samsung_inputs.py", "SamsungInputs._exchange"),
            ("adapters/tv_samsung_proof.py", "prove_phone_permission"),
        }
    ),
    # O `tv-pair` digitado no terminal é a exceção declarada: passa por `PromptGuard.at_terminal()`.
    START_PAIRING: frozenset({("adapters/tv_pairing.py", "pair_tv")}),
    ADB_CONNECT: frozenset({("adapters/tv_adb.py", "AdbTv._handshake_locked")}),
}

SAMSUNG_BUILDERS = {"_InputsWs", "_PairingWs", "_ProofWs", "_SamsungTvWs", "SamsungTVWS"}


class _Scanner(ast.NodeVisitor):
    def __init__(self, path: str) -> None:
        self.path = path
        self.scope: list[str] = []
        self.found: list[tuple[str, str]] = []  # (regra, função qualificada)

    def _visit_scope(self, node: ast.AST, name: str) -> None:
        self.scope.append(name)
        self.generic_visit(node)
        self.scope.pop()

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self._visit_scope(node, node.name)

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._visit_scope(node, node.name)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._visit_scope(node, node.name)

    def _here(self) -> str:
        return ".".join(self.scope) or "<modulo>"

    def visit_Attribute(self, node: ast.Attribute) -> None:
        # Tanto `client.open()` quanto `to_thread(client.open)`: a referência já abre o aviso.
        if node.attr == "open" and self._is_samsung_client(node.value):
            self.found.append((OPEN_ON_CLIENT, self._here()))
        if node.attr == "async_start_pairing":
            self.found.append((START_PAIRING, self._here()))
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        name = _called_name(node.func)
        if name in SAMSUNG_BUILDERS:
            self.found.append((BUILD_SAMSUNG, self._here()))
        if (
            name == "_exec"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and node.args[0].value == "connect"
        ):
            self.found.append((ADB_CONNECT, self._here()))
        self.generic_visit(node)

    def _is_samsung_client(self, value: ast.expr) -> bool:
        # Só nos módulos da Samsung: `open` de arquivo, de URL e de imagem é outra coisa.
        if "samsung" not in self.path:
            return False
        name = _called_name(value)
        return name is not None and name.lstrip("_").endswith(("client", "ws", "tv"))


def _called_name(node: ast.expr) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return None


def _listed(rule: str, path: str, where: str) -> tuple[str, str] | None:
    """A entrada da lista que cobre `where`: a própria função ou uma função aninhada nela."""
    for allowed_path, allowed_where in ALLOWED[rule]:
        if path == allowed_path and (
            where == allowed_where or where.startswith(allowed_where + ".")
        ):
            return allowed_path, allowed_where
    return None


def violations(source: str, path: str) -> list[str]:
    """Os pontos de `source` (como se fosse o arquivo `path` de `src/uniover_agent`) que abrem um
    aviso fora da lista fechada."""
    scanner = _Scanner(path)
    scanner.visit(ast.parse(source))
    return [
        f"{path}: {where} {rule}"
        for rule, where in scanner.found
        if _listed(rule, path, where) is None
    ]


def scan_tree() -> tuple[list[str], set[tuple[str, str]]]:
    problems: list[str] = []
    seen: set[tuple[str, str]] = set()
    for file in sorted(SRC.rglob("*.py")):
        relative = file.relative_to(SRC).as_posix()
        source = file.read_text(encoding="utf-8")
        scanner = _Scanner(relative)
        scanner.visit(ast.parse(source))
        for rule, where in scanner.found:
            entry = _listed(rule, relative, where)
            if entry is not None:
                seen.add(entry)
            else:
                problems.append(f"{relative}: {where} {rule}")
    return problems, seen


def test_only_the_listed_functions_open_a_prompt() -> None:
    problems, _ = scan_tree()
    assert problems == []


def test_every_listed_function_still_exists_and_does_it() -> None:
    # A lista não envelhece sozinha: um nome renomeado sem atualizá-la cai aqui.
    _, seen = scan_tree()
    listed = {pair for allowed in ALLOWED.values() for pair in allowed}
    assert listed <= seen, sorted(listed - seen)


def test_a_new_samsung_caller_is_caught() -> None:
    source = (
        "class NewFeature:\n"
        "    async def wake_up(self):\n"
        "        await self._call_client(self._client.open)\n"
    )
    assert violations(source, "adapters/tv_samsung.py") == [
        f"adapters/tv_samsung.py: NewFeature.wake_up {OPEN_ON_CLIENT}"
    ]


def test_a_second_samsung_client_builder_is_caught() -> None:
    source = "def make(host):\n    return SamsungTVWS(host)\n"
    assert violations(source, "adapters/tv_new.py") == [f"adapters/tv_new.py: make {BUILD_SAMSUNG}"]


def test_a_new_android_pairing_caller_is_caught() -> None:
    source = "async def go(client):\n    await client.async_start_pairing()\n"
    assert violations(source, "composition/tv.py") == [f"composition/tv.py: go {START_PAIRING}"]


def test_a_new_adb_connect_is_caught() -> None:
    source = (
        "class AdbTv:\n"
        "    async def retry(self):\n"
        "        await self._exec('connect', self._serial)\n"
    )
    assert violations(source, "adapters/tv_adb.py") == [
        f"adapters/tv_adb.py: AdbTv.retry {ADB_CONNECT}"
    ]


def test_the_listed_places_pass_and_unrelated_open_is_ignored() -> None:
    allowed = (
        "class SamsungTvDriver:\n"
        "    async def connect(self):\n"
        "        await self._call_client(client.open)\n"
    )
    assert violations(allowed, "adapters/tv_samsung.py") == []
    unrelated = "def read(path):\n    return path.open('rb')\n"
    assert violations(unrelated, "adapters/tv_samsung.py") == []
