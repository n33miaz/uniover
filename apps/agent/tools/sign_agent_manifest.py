"""Gera as chaves e assina o manifesto de atualização do agente (Ed25519 e ML-DSA-65).

A chave privada nunca é impressa nem escrita em arquivo por esta ferramenta: `generate-key` a
entrega direto ao segredo do ambiente protegido de publicação, pela entrada padrão do `gh`.
"""

import argparse
import base64
import json
import os
import re
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PrivateKey

SECONDS_PER_DAY = 86_400
DEFAULT_EXPIRES_DAYS = 90
VARIABLE = "AGENT_SIGNING_KEY"
VARIABLE_PQ = "AGENT_SIGNING_KEY_PQ"
PQ_SUFFIX = ".mldsa65"
DEFAULT_REPOSITORY = "n33miaz/uniover"
DEFAULT_ENVIRONMENT = "production"
SECRET_NAME = re.compile(r"[A-Z_][A-Z0-9_]*")

type PrivateKey = Ed25519PrivateKey | MLDSA65PrivateKey


def manifest_message(fields: dict[str, str | int]) -> bytes:
    """Mantém a serialização exatamente igual à verificada pelo agente."""
    return json.dumps(fields, ensure_ascii=True, separators=(",", ":"), sort_keys=True).encode(
        "ascii"
    )


def encoded_private_key(value: str) -> Ed25519PrivateKey:
    """Lê a semente Ed25519 de 32 bytes, em Base64, sem aceitá-la por argumento."""
    try:
        raw = base64.b64decode(value, validate=True)
        return Ed25519PrivateKey.from_private_bytes(raw)
    except (ValueError, TypeError) as exc:
        raise ValueError(
            "AGENT_SIGNING_KEY deve ser uma chave Ed25519 de 32 bytes em Base64"
        ) from exc


def encoded_private_key_pq(value: str) -> MLDSA65PrivateKey:
    """Reads the 32-byte ML-DSA-65 seed, in Base64."""
    try:
        return MLDSA65PrivateKey.from_seed_bytes(base64.b64decode(value, validate=True))
    except (ValueError, TypeError, UnsupportedAlgorithm) as exc:
        raise ValueError(
            f"{VARIABLE_PQ} deve ser uma semente ML-DSA-65 de 32 bytes em Base64"
        ) from exc


def public_text(private_key: PrivateKey) -> str:
    """The public key in the format of the lists embedded in the agent."""
    return base64.b64encode(private_key.public_key().public_bytes_raw()).decode("ascii")


def signer_public_pq() -> str | None:
    """The public key of `AGENT_SIGNING_KEY_PQ`, or `None` when the secret does not exist."""
    secret = os.environ.get(VARIABLE_PQ, "")
    return public_text(encoded_private_key_pq(secret)) if secret else None


def positive_days(value: str) -> int:
    """A validade em dias inteiros, a partir de um."""
    days = int(value)
    if days < 1:
        raise ValueError(value)
    return days


def generate_key(
    args: argparse.Namespace,
    run: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> int:
    """Creates a pair, stores the private key as a new secret and prints only the public key.

    An existing secret is never replaced: the installed agents may depend on its key, and a secret
    cannot be read back.
    """
    pq = args.algorithm == "ml-dsa-65"
    # GitHub ignores the case of secret names, so a name in another case is the same secret.
    name = (args.name or (VARIABLE_PQ if pq else VARIABLE)).upper()
    if not SECRET_NAME.fullmatch(name):
        print("erro: nome de segredo inválido (use letras, números e _).", file=sys.stderr)
        return 2
    place = ["--env", args.environment, "--repo", args.repo]
    try:
        listed = run(
            ["gh", "secret", "list", *place, "--json", "name", "--jq", ".[].name"],
            stdout=subprocess.PIPE,
            text=True,
            check=False,
        )
        if listed.returncode != 0:
            print("erro: não consegui listar os segredos; nada foi criado.", file=sys.stderr)
            return 2
        if name in listed.stdout.upper().split():
            print(f"erro: o segredo {name} já existe e não é substituído.", file=sys.stderr)
            return 1
        private_key: PrivateKey = (
            MLDSA65PrivateKey.generate() if pq else Ed25519PrivateKey.generate()
        )
        stored = run(
            ["gh", "secret", "set", name, *place],
            input=base64.b64encode(private_key.private_bytes_raw()).decode("ascii"),
            text=True,
            check=False,
        )
    except OSError as exc:
        print(f"erro: não consegui executar o gh ({type(exc).__name__}).", file=sys.stderr)
        return 2
    if stored.returncode != 0:
        print(f"erro: o gh não gravou o segredo {name}.", file=sys.stderr)
        return 2
    print(f"Segredo {name} criado no ambiente {args.environment} de {args.repo}.")
    print(f"{name.replace('_KEY', '_PUBLIC_KEY', 1)}={public_text(private_key)}")
    return 0


def public_key() -> int:
    """Imprime só a chave pública correspondente ao segredo do ambiente."""
    secret = os.environ.get("AGENT_SIGNING_KEY", "")
    if not secret:
        print(
            "erro: o segredo AGENT_SIGNING_KEY não está disponível neste ambiente.", file=sys.stderr
        )
        return 2
    try:
        private_key = encoded_private_key(secret)
    except ValueError as exc:
        print(f"erro: {exc}", file=sys.stderr)
        return 2
    public = private_key.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    print(base64.b64encode(public).decode("ascii"))
    return 0


def sign(args: argparse.Namespace) -> int:
    """Assina e grava o manifesto sem registrar a chave privada em disco ou nos argumentos."""
    secret = os.environ.get("AGENT_SIGNING_KEY", "")
    if not secret:
        print(
            "erro: o segredo AGENT_SIGNING_KEY não está disponível neste ambiente.", file=sys.stderr
        )
        return 2
    try:
        private_key = encoded_private_key(secret)
    except ValueError as exc:
        print(f"erro: {exc}", file=sys.stderr)
        return 2
    fields: dict[str, str | int] = {
        "format": 1,
        "version": args.version,
        "commit": args.commit,
        "archiveSha256": args.archive_sha256,
        "archiveUrl": args.archive_url,
        "sequence": args.sequence,
        "expires": args.sequence + args.expires_days * SECONDS_PER_DAY,
    }
    message = manifest_message(fields)
    secret_pq = os.environ.get(VARIABLE_PQ, "")
    if secret_pq:
        # A separate file: released agents refuse a manifest with a field they do not know.
        try:
            signature_pq = encoded_private_key_pq(secret_pq).sign(message)
        except ValueError as exc:
            print(f"erro: {exc}", file=sys.stderr)
            return 2
        Path(args.output).with_suffix(PQ_SUFFIX).write_bytes(base64.b64encode(signature_pq) + b"\n")
    signature = private_key.sign(message)
    manifest = fields | {"signature": base64.b64encode(signature).decode("ascii")}
    Path(args.output).write_text(
        json.dumps(manifest, ensure_ascii=True, separators=(",", ":"), sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return 0


def embedded_keys() -> tuple[str, ...]:
    """As chaves públicas embutidas no agente deste checkout (a lista que ele aceita)."""
    from uniover_agent.adapters.self_update import MANIFEST_PUBLIC_KEYS  # noqa: PLC0415

    return tuple(MANIFEST_PUBLIC_KEYS)


def embedded_keys_pq() -> tuple[str, ...]:
    """The ML-DSA-65 public keys embedded in the agent of this checkout."""
    from uniover_agent.adapters.self_update import MANIFEST_PUBLIC_KEYS_PQ  # noqa: PLC0415

    return tuple(MANIFEST_PUBLIC_KEYS_PQ)


def decide_activation_pq(
    embedded: tuple[str, ...],
    embedded_pq: tuple[str, ...],
    signer: str | None,
    signer_pq: str | None,
) -> tuple[str, str]:
    """What the second signature changes in the publication: `("ok" | "fail", message)`.

    A version with an ML-DSA-65 key embedded never goes out without both signatures: the agents that
    install it would be left without a way to update.
    """
    problem = notice = ""
    if embedded_pq and not embedded:
        problem = "há chave ML-DSA-65 embutida sem chave Ed25519: o agente exige as duas."
    elif embedded_pq and signer_pq is None:
        problem = f"o agente embute chave ML-DSA-65, mas {VARIABLE_PQ} não está cadastrado."
    elif embedded_pq and signer_pq not in embedded_pq:
        problem = f"a chave pública de {VARIABLE_PQ} não está embutida em MANIFEST_PUBLIC_KEYS_PQ."
    elif signer_pq is not None and signer is None:
        notice = f"{VARIABLE_PQ} sozinho não assina: a segunda assinatura acompanha a Ed25519."
    elif signer_pq is not None and not embedded_pq:
        # The key to embed later is the one that signed a public Release, so the log keeps it.
        notice = f"a segunda assinatura será anexada; pública ML-DSA-65: {signer_pq}"
    return ("fail", problem) if problem else ("ok", notice)


def decide_activation(embedded: tuple[str, ...], secret_public: str | None) -> tuple[str, str]:
    """Decide o que o job de publicação faz: `("sign" | "skip" | "fail", mensagem)`.

    `secret_public` é a pública do segredo `AGENT_SIGNING_KEY` (`None` se ele não existe).
    Uma versão com chave embutida nunca sai sem manifesto assinado: os agentes que a instalarem
    passam a exigi-lo, e ficariam sem caminho de atualização.
    """
    if secret_public is None:
        if embedded:
            return (
                "fail",
                "o agente deste commit embute chave pública, mas AGENT_SIGNING_KEY não está"
                " cadastrado:"
                " a versão não pode sair sem manifesto assinado.",
            )
        return (
            "skip",
            "AGENT_SIGNING_KEY não está cadastrado: o Release segue sem manifesto assinado"
            " (a assinatura ainda não está ativa).",
        )
    if not embedded:
        return (
            "sign",
            "nenhuma chave pública está embutida no agente: o manifesto é anexado, mas só passa a"
            " valer na versão que embutir a chave de AGENT_SIGNING_KEY.",
        )
    if secret_public not in embedded:
        return (
            "fail",
            "a chave pública de AGENT_SIGNING_KEY não está embutida em MANIFEST_PUBLIC_KEYS.",
        )
    return "sign", ""


def activation() -> int:
    """Imprime `sign` ou `skip` (stdout) e as anotações do GitHub (stderr); falha se não puder."""
    secret = os.environ.get("AGENT_SIGNING_KEY", "")
    secret_public: str | None = None
    if secret:
        try:
            raw = (
                encoded_private_key(secret)
                .public_key()
                .public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
            )
        except ValueError as exc:
            print(f"::error::{exc}", file=sys.stderr)
            return 2
        secret_public = base64.b64encode(raw).decode("ascii")
    try:
        signer_pq = signer_public_pq()
    except ValueError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 2
    action_pq, message_pq = decide_activation_pq(
        embedded_keys(), embedded_keys_pq(), secret_public, signer_pq
    )
    if action_pq == "fail":
        print(f"::error::{message_pq}", file=sys.stderr)
        return 1
    if message_pq:
        print(f"::notice::{message_pq}", file=sys.stderr)
    action, message = decide_activation(embedded_keys(), secret_public)
    if action == "fail":
        print(f"::error::{message}", file=sys.stderr)
        return 1
    if message:
        print(f"::warning::{message}", file=sys.stderr)
    print(action)
    return 0


def verify(args: argparse.Namespace) -> int:
    """Confere o manifesto de um Release já público, sem a chave privada e sem alterar nada.

    Com chave embutida, o manifesto precisa passar pela mesma leitura que o agente faz. Sem chave
    embutida o agente o ignora: a falta só avisa, e um manifesto presente precisa ser do commit.
    """
    from uniover_agent.adapters.self_update import UpdateRejected, read_manifest  # noqa: PLC0415

    keyed = bool(embedded_keys() or embedded_keys_pq())
    path = Path(args.manifest)
    if not path.is_file():
        if keyed:
            print(
                "::error::o Release já é público sem o manifesto assinado, que o agente deste"
                " commit exige. Nada é substituído.",
                file=sys.stderr,
            )
            return 1
        print("::warning::o Release já é público sem manifesto assinado.", file=sys.stderr)
        return 0
    try:
        if keyed:
            second = path.with_suffix(PQ_SUFFIX)
            signature_pq = second.read_bytes() if second.is_file() else None
            read_manifest(path.read_bytes(), args.commit, signature_pq)
        else:
            document = json.loads(path.read_bytes())
            if not isinstance(document, dict) or document.get("commit") != args.commit:
                raise UpdateRejected("o manifesto assinado não é do commit esperado")
    except (UpdateRejected, ValueError) as exc:
        print(f"::error::manifesto do Release público recusado: {exc}", file=sys.stderr)
        return 1
    print("Manifesto do Release público conferido.")
    return 0


def parser() -> argparse.ArgumentParser:
    """Declara os comandos locais, mantendo o segredo fora da linha de comando."""
    result = argparse.ArgumentParser(description=__doc__)
    commands = result.add_subparsers(dest="command", required=True)
    key_parser = commands.add_parser(
        "generate-key",
        help="gera um par, guarda a privada como segredo e mostra só a pública",
        description="Só uma pessoa por vez cria uma chave: o gh não grava um segredo apenas se ele"
        " não existe, e duas execuções ao mesmo tempo deixam uma delas com uma pública sem a"
        " privada correspondente.",
    )
    key_parser.add_argument("--algorithm", choices=("ed25519", "ml-dsa-65"), default="ed25519")
    key_parser.add_argument("--name", help="outro nome de segredo, para uma rotação")
    key_parser.add_argument("--environment", default=DEFAULT_ENVIRONMENT)
    key_parser.add_argument("--repo", default=DEFAULT_REPOSITORY)
    commands.add_parser("public-key", help="mostra a pública correspondente ao segredo")
    commands.add_parser(
        "activation", help="decide se a publicação assina, pula ou falha (sign/skip)"
    )
    verify_parser = commands.add_parser("verify", help="confere o manifesto de um Release público")
    verify_parser.add_argument("--commit", required=True)
    verify_parser.add_argument("--manifest", required=True)
    sign_parser = commands.add_parser("sign", help="assina um manifesto de Release")
    sign_parser.add_argument("--version", required=True)
    sign_parser.add_argument("--commit", required=True)
    sign_parser.add_argument("--archive-sha256", required=True)
    sign_parser.add_argument("--archive-url", required=True)
    sign_parser.add_argument("--sequence", required=True, type=int)
    sign_parser.add_argument(
        "--expires-days",
        type=positive_days,
        default=DEFAULT_EXPIRES_DAYS,
        help="dias, a partir de --sequence, até o agente avisar que espera um Release mais novo",
    )
    sign_parser.add_argument("--output", required=True)
    return result


def main() -> int:
    """Executa o comando solicitado."""
    args = parser().parse_args()
    if args.command == "generate-key":
        return generate_key(args)
    if args.command == "public-key":
        return public_key()
    if args.command == "activation":
        return activation()
    if args.command == "verify":
        return verify(args)
    return sign(args)


if __name__ == "__main__":
    raise SystemExit(main())
