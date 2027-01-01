"""O que o passo de administrador pode usar: só os bytes conferidos antes do pedido.

O pedido leva o SHA-256 de cada script e um resumo do resto (a lista de dependências e o código do
agente). O passo elevado copia tudo para pastas em que só administradores escrevem e só segue se as
cópias derem os mesmos valores. No instalador esses valores saem do pacote que ele traz
(`Get-ReleaseInputs`), não da pasta instalada. O `uv` fica fora do resumo: o passo elevado só roda o
de hash fixo no script. Nada aqui fala com o Windows.
"""

import hashlib
import json
import os
import stat
from base64 import b64encode
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Final

# Códigos de saída do passo elevado, iguais nos scripts (`$InputsChangedExit`, `$HelperLateExit` e
# `$PrelogonFailedExit`).
EXIT_CHANGED: Final = 3
EXIT_HELPER_LATE: Final = 4
EXIT_PRELOGON_FAILED: Final = 5
CHANGED_TEXT: Final = (
    "Os arquivos do UniOver mudaram durante o pedido e nada foi instalado nem removido. "
    "Rode de novo."
)
# Teto do comando codificado; o Windows aceita 32.767 caracteres na linha inteira.
COMMAND_LIMIT: Final = 28_000
_CODE: Final = "src/uniover_agent"
_CACHE: Final = "__pycache__"
_SWITCHES: Final = frozenset({"-AllowInsecure"})

# Só as pastas de módulos do Windows PowerShell; o motivo está em `install-presence.ps1`.
_MODULE_PATH: Final = (
    r"$env:PSModulePath = $PSHOME + '\Modules;' + "
    r"[Environment]::GetFolderPath('ProgramFiles') + '\WindowsPowerShell\Modules'"
)
# O mesmo texto está em `install-windows.ps1`. A pasta nasce com a ACL protegida, antes de qualquer
# arquivo; os valores chegam como dados; as cópias saem uma a uma, pelo nome. Antes de qualquer
# script, cada pasta do caminho, da raiz do disco até a das cópias, precisa ser uma pasta de
# verdade, de um administrador, que só administradores podem apagar, renomear ou trocar (`$swap`).
# Criar algo ao lado não troca nada, e a raiz do disco não pode ser apagada: por isso não contam, e
# as pastas do Windows com as permissões de fábrica passam. S-1-15-* só restringe aplicativos de
# pacote, e S-1-3-4 é o próprio dono, já conferido.
BOOTSTRAP: Final = r"""function Invoke-PinnedStep([string]$Data) {
    $ErrorActionPreference = 'Stop'
    $code = 1; $copies = @()
    $root = [Environment]::GetFolderPath('ProgramFiles')
    $parent = $root + '\UniOver'; $base = $parent + '\elevated'
    $stage = $base + '\' + [Guid]::NewGuid()
    try {
        $step = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Data)) | ConvertFrom-Json
        $acl = New-Object Security.AccessControl.DirectorySecurity
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($id in 'S-1-5-18', 'S-1-5-32-544') {
            $sid = New-Object Security.Principal.SecurityIdentifier $id
            $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
        }
        $acl.SetOwner($sid)
        $above = @(); $kind = [Security.Principal.SecurityIdentifier]
        for ($up = $root; $up; $up = [IO.Path]::GetDirectoryName($up)) { $above += $up }
        foreach ($folder in $above + $parent + $base + $stage) {
            if ($folder -eq $parent) { [void][IO.Directory]::CreateDirectory($folder) }
            elseif ($above -notcontains $folder) { [void][IO.Directory]::CreateDirectory($folder, $acl) }
            if ([IO.File]::GetAttributes($folder) -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
            $now = [IO.Directory]::GetAccessControl($folder, 'Access, Owner')
            $swap = if ([IO.Path]::GetDirectoryName($folder)) { 0x500D0040 } else { 0x500C0040 }
            $who = @($now.GetOwner($kind).Value)
            foreach ($rule in $now.GetAccessRules($true, $true, $kind)) {
                if ($rule.AccessControlType -ne 'Allow' -or ($rule.PropagationFlags -band 2)) { continue }
                if ([int]$rule.FileSystemRights -band $swap) { $who += $rule.IdentityReference.Value }
            }
            if (@($who | Where-Object { $_ -ne $sid.Value -and $_ -notmatch '^S-1-(3-4$|15-|5-(18|32-544|80-956008885-3418522649-1831038044-1853292631-2271478464)$)' })) { throw 'open' }
        }
        $entry = [IO.Path]::GetFileName($step.Script)
        $names = @($step.Hashes.PSObject.Properties | ForEach-Object { $_.Name })
        if ($names -cnotcontains $entry -or $names -cnotmatch '^[a-z-]+\.ps1$') { throw 'script' }
        $same = $true
        foreach ($name in $names) {
            $from = [IO.Path]::GetDirectoryName($step.Script) + '\' + $name
            $copy = $stage + '\' + $name
            $copies += $copy
            if ([IO.File]::Exists($from)) { [IO.File]::Copy($from, $copy) } else { $same = $false; break }
            $hash = [Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($copy))
            if ([BitConverter]::ToString($hash).Replace('-', '') -ne $step.Hashes.$name) { $same = $false; break }
        }
        if ($same) {
            $values = @{}
            foreach ($item in $step.PSObject.Properties) {
                if ('Script', 'Hashes' -cnotcontains $item.Name) { $values[$item.Name] = $item.Value }
            }
            $global:LASTEXITCODE = 1
            & ($stage + '\' + $entry) @values | Out-Null
            $code = $LASTEXITCODE
        } else { $code = 3 }
    }
    catch { $code = 1 }
    foreach ($copy in $copies) {
        try { [IO.File]::SetAttributes($copy, 'Normal'); [IO.File]::Delete($copy) } catch { }
    }
    foreach ($folder in $stage, $base, $parent) { try { [IO.Directory]::Delete($folder) } catch { } }
    return $code
}"""  # noqa: E501 - o texto é igual ao do instalador, que não quebra linhas


class InputsError(Exception):
    """Um arquivo que o passo elevado não pode usar."""


def _sha256(path: Path) -> str:
    entry = os.lstat(path)
    reparse = getattr(entry, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    if reparse or not stat.S_ISREG(entry.st_mode):
        raise InputsError(f"'{path}' é um link ou não é um arquivo comum")
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def _code_files(folder: Path) -> Iterator[Path]:
    if folder.is_symlink() or folder.is_junction():
        raise InputsError(f"'{folder}' é um link")
    for path in folder.iterdir():
        if not path.is_dir() or path.is_symlink():
            yield path
        elif path.name != _CACHE:
            yield from _code_files(path)


def inputs_digest(source: Path | str, _uv: Path | str | None = None) -> str:
    """O resumo do `pyproject.toml`, do `uv.lock` e do código, como `Get-InputsDigest` no
    `install-presence.ps1` e `Get-ReleaseInputs` no `install-windows.ps1`. O `uv` de quem chama não
    entra: o passo elevado o confere sozinho. Levanta `InputsError` ou `OSError`."""
    root = Path(source)
    files = {name: root / name for name in ("pyproject.toml", "uv.lock")}
    files |= {path.relative_to(root).as_posix(): path for path in _code_files(root / _CODE)}
    lines = []
    for name, path in files.items():
        if not name.isascii():
            raise InputsError(f"'{path}' tem um nome fora do ASCII")
        lines.append(f"{_sha256(path)}  {name}\n")
    return hashlib.sha256("".join(sorted(lines)).encode()).hexdigest()


def step_data(script: Path, loaded: Sequence[str], arguments: Sequence[str]) -> str:
    """O passo em JSON e base64: o script, o SHA-256 dele e dos que ele carrega, e os valores."""
    values: dict[str, object] = {}
    rest = iter(arguments)
    for name in rest:
        values[name.removeprefix("-")] = True if name in _SWITCHES else next(rest)
    names = dict.fromkeys((script.name, *loaded))
    hashes = {name: _sha256(script.with_name(name)) for name in names}
    step = {**values, "Script": str(script), "Hashes": hashes}
    return b64encode(json.dumps(step).encode()).decode()


def pinned_parameters(data: str) -> str:
    """Os parâmetros do PowerShell elevado para um passo de `step_data` (só base64: sem aspas)."""
    text = f"{_MODULE_PATH}\n{BOOTSTRAP}\nexit (Invoke-PinnedStep '{data}')\n"
    encoded = b64encode(text.encode("utf-16-le")).decode()
    if len(encoded) > COMMAND_LIMIT:
        raise InputsError("o comando do passo de administrador ficou longo demais")
    head = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden"
    return f"{head} -EncodedCommand {encoded}"
