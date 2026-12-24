"""Servidor local do ensaio de atualização que faz as vezes do GitHub.

Responde o commit atual, o zip e a árvore de cada commit oferecido, no formato do GitHub. Escuta só
em 127.0.0.1. Só o ensaio (`upgrade_drill.py`) e o teste dele o usam.
"""

import contextlib
import hashlib
import http.server
import io
import json
import re
import threading
import time
import zipfile


def git_blob_sha1(data: bytes) -> str:
    """O hash que o git da a um arquivo (`blob <tamanho>\\0<bytes>`)."""
    return hashlib.sha1(b"blob %d\0" % len(data) + data, usedforsecurity=False).hexdigest()


def tree_listing(files: dict[str, bytes]) -> bytes:
    """A resposta de `GET /repos/<repo>/git/trees/<sha>?recursive=1`, no formato do GitHub.

    Um item por arquivo, com o caminho a partir da raiz do repositorio e o hash do git do texto
    normalizado em LF (o que o repositorio guarda; o zip do `git archive` pode sair em CRLF, e a
    conferencia da atualizacao aceita os dois). E o que `self_update.fetch_git_tree` le.
    """
    entries = [
        {
            "path": name,
            "mode": "100644",
            "type": "blob",
            "sha": git_blob_sha1(files[name].replace(b"\r\n", b"\n")),
        }
        for name in sorted(files)
    ]
    return json.dumps({"sha": "", "tree": entries, "truncated": False}).encode()


def archive_files(archive: bytes) -> dict[str, bytes]:
    """Os arquivos de um zip no formato do GitHub (sem a pasta `uniover-<sha>/`)."""
    found: dict[str, bytes] = {}
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        for info in bundle.infolist():
            if info.is_dir():
                continue
            _, separator, name = info.filename.partition("/")
            if separator:
                found[name] = bundle.read(info)
    return found


class Feed:
    """O que o "GitHub" do ensaio responde agora: o commit atual, os zips e as arvores."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.sha = ""
        self.archives: dict[str, bytes] = {}
        # A arvore de cada commit oferecido: e a que o "GitHub" diz ser o conteudo dele.
        self.trees: dict[str, bytes] = {}
        self.hits: list[str] = []
        # Quanto a consulta ao commit demora a responder (a rede "presa" da fase G).
        self.stall_seconds = 0.0
        # Commits cujo zip chega pela metade: a conexao fecha antes do tamanho anunciado.
        self.cut: set[str] = set()

    def offer(
        self, sha: str, archive: bytes | None, tree_files: dict[str, bytes] | None = None
    ) -> None:
        """Oferece o commit `sha`. A arvore dele e a do zip, salvo `tree_files` (o conteudo
        verdadeiro do commit, para o ensaio oferecer um pacote que NAO bate com ela)."""
        with self.lock:
            self.sha = sha
            if archive is not None:
                self.archives[sha] = archive
                try:
                    truth = tree_files if tree_files is not None else archive_files(archive)
                except zipfile.BadZipFile:
                    return  # nao e um zip: sem arvore (o "GitHub" nao teria o que listar)
                self.trees[sha] = tree_listing(truth)

    def downloads(self, sha: str) -> int:
        with self.lock:
            return self.hits.count(f"/archive/{sha}.zip")


def start_feed(feed: Feed) -> tuple[http.server.ThreadingHTTPServer, int]:
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            with feed.lock:
                feed.hits.append(self.path)
                match = re.fullmatch(r"/archive/([0-9a-f]{40})\.zip", self.path)
                tree = re.fullmatch(r"/tree/([0-9a-f]{40})", self.path)
                if self.path == "/commit":
                    body, kind = json.dumps({"sha": feed.sha}).encode(), "application/json"
                elif match and match.group(1) in feed.archives:
                    body, kind = feed.archives[match.group(1)], "application/zip"
                elif tree and tree.group(1) in feed.trees:
                    body, kind = feed.trees[tree.group(1)], "application/json"
                else:
                    body, kind = b"", ""
                size = len(body)
                if match and match.group(1) in feed.cut:
                    body = body[: size // 2]
            if not kind:
                self.send_error(404)
                return
            if self.path == "/commit" and feed.stall_seconds:
                time.sleep(feed.stall_seconds)
            # O cliente pode ter sido morto no prazo enquanto esperava: isso nao e erro do ensaio.
            with contextlib.suppress(OSError):
                self.send_response(200)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(size))
                self.end_headers()
                self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:
            return None

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, int(server.server_address[1])
