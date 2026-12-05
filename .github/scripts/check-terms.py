#!/usr/bin/env python3
"""Conferência de termos proibidos nos arquivos rastreados e nas mensagens dos commits do PR.

A lista vive fora do git, no segredo FORBIDDEN_TERMS (variável de ambiente de mesmo nome). Uma linha por regra:
  - linhas vazias e as que começam com # são ignoradas;
  - `re:<expressão>` é expressão regular (Python `re`, sem diferença de maiúscula);
  - o resto é texto literal casado por palavra inteira, sem diferença de maiúscula, com `\\` e `/` como o mesmo separador;
  - `allow:<n> <glob>` é exceção: a regra da linha <n> não conta nos arquivos cujo caminho casa com <glob> (fnmatch,
    `*` atravessa `/`). Exceção que não aponta para uma regra reprova.
Arquivos binários (com byte nulo no início) não são lidos. Falha fechado: lista ausente, vazia ou inválida reprova.
Nunca imprime os termos nem onde casaram: só as contagens.
Uso: check-terms.py [base head]   (com base e head, varre também as mensagens dos commits base..head)
"""
import fnmatch
import os
import re
import subprocess
import sys


def fail(msg):
    print("::error::" + msg)
    sys.exit(1)


def compile_rule(text):
    if text.startswith("re:"):
        return re.compile(text[3:], re.I)
    rx = "".join("[\\\\/]" if ch in ("\\", "/") else re.escape(ch) for ch in text)
    if text[0].isalnum():
        rx = r"(?<![^\W_])" + rx
    if text[-1].isalnum():
        rx = rx + r"(?![^\W_])"
    return re.compile(rx, re.I)


def parse(raw):
    rules, allows = {}, []
    for n, line in enumerate(raw.splitlines(), 1):
        t = line.rstrip("\r")
        if not t.strip() or t.startswith("#"):
            continue
        if t.startswith("allow:"):
            m = re.match(r"^allow:(\d+)\s+(\S+)\s*$", t)
            if not m:
                fail("exceção mal formada na linha %d da lista; falha fechada." % n)
            allows.append((n, int(m.group(1)), m.group(2)))
            continue
        try:
            rules[n] = compile_rule(t)
        except re.error:
            fail("regra inválida na linha %d da lista; falha fechada." % n)
    if not rules:
        fail("a lista não tem nenhuma regra; falha fechada.")
    for n, target, _ in allows:
        if target not in rules:
            fail("a exceção da linha %d não aponta para uma regra; falha fechada." % n)
    return rules, allows


def main(argv):
    raw = os.environ.get("FORBIDDEN_TERMS", "")
    if not raw.strip():
        fail("lista de termos ausente ou vazia; falha fechada.")
    rules, allows = parse(raw)

    files = subprocess.run(["git", "ls-files", "-z"], capture_output=True, check=True).stdout.split(b"\0")
    texts, binaries = [], 0
    for f in files:
        if not f:
            continue
        path = f.decode("utf-8", errors="ignore")
        try:
            with open(f, "rb") as fh:
                data = fh.read()
        except OSError:
            continue
        if b"\0" in data[:8000]:
            binaries += 1
            continue
        texts.append((path, data.decode("utf-8", errors="ignore")))
    if len(argv) == 2:
        out = subprocess.run(["git", "log", "--format=%B", argv[0] + ".." + argv[1]], capture_output=True, check=True)
        texts.append((None, out.stdout.decode("utf-8", errors="ignore")))

    hit, excused = set(), 0
    for n, rx in rules.items():
        globs = [g for _, target, g in allows if target == n]
        for path, text in texts:
            if not rx.search(text):
                continue
            if path is not None and any(fnmatch.fnmatchcase(path, g) for g in globs):
                excused += 1
                continue
            hit.add(n)
            break
    print("regras: %d; exceções: %d; regras com casamento: %d; casamentos em exceção: %d; arquivos varridos: %d; binários pulados: %d"
          % (len(rules), len(allows), len(hit), excused, len(texts), binaries))
    if hit:
        fail("%d regra(s) da lista de termos proibidos casaram." % len(hit))


if __name__ == "__main__":
    main(sys.argv[1:])
