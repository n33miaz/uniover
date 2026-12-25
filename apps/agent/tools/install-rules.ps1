# Rules shared by the scripts of the agent. Somente ASCII e compativel com Windows PowerShell 5.1.
# Each of these scripts runs alone: install-windows.ps1 is downloaded by itself, launcher.ps1 and run-agent.fallback.ps1 are
# copied to the fixed folder and start when `app` is missing. So they carry the text between the marks instead of loading it.
# Change it here first and copy it to all of them: tests/test_install_rules.py compares the copies. Each script says in its
# own Get-OwnedItemPattern which names below the install folder it may stop.
# --- install-rules.ps1: start ---
function Get-FullPath([string]$Path) {
    return [System.IO.Path]::GetFullPath($Path).TrimEnd('\')
}

function Test-InsideRoot([string]$Path, [string]$Root) {
    # Strictly below $Root: both resolved first (`..`), then compared up to the separator, so C:\a\UniOver2 is not inside
    # C:\a\UniOver. A relative path, or one that cannot be resolved, is outside.
    try {
        if (-not $Path -or -not $Root) { return $false }
        if (-not [System.IO.Path]::IsPathRooted($Path) -or -not [System.IO.Path]::IsPathRooted($Root)) { return $false }
        return (Get-FullPath $Path).StartsWith((Get-FullPath $Root) + '\', [System.StringComparison]::OrdinalIgnoreCase)
    } catch { return $false }
}

function Resolve-InsideRoot([string]$Relative, [string]$Root) {
    # The full path of a relative one that came from a file or a package. Nothing if it is absolute, has `..` or leaves $Root.
    try {
        if (-not $Relative -or $Relative.Length -gt 260) { return $null }
        if ([System.IO.Path]::IsPathRooted($Relative) -or $Relative -match '(^|[\\/])\.\.([\\/]|$)') { return $null }
        $full = [System.IO.Path]::GetFullPath((Join-Path $Root $Relative))
        if (Test-InsideRoot $full $Root) { return $full }
    } catch { }
    return $null
}

function Assert-InsideRoot([string]$Path, [string]$Root) {
    # For a folder about to be removed whole: the resolved path, or an error if it is not below $Root or is reached through a
    # link: what is behind it is not ours. $Root itself may be a link, as when the installation was moved to another disk. A
    # level that cannot be read counts as a link.
    if (-not (Test-InsideRoot $Path $Root)) { throw "fora da pasta ${Root}: $Path" }
    $full = Get-FullPath $Path
    $top = Get-FullPath $Root
    $level = [System.IO.Path]::GetDirectoryName($full)
    while ($level -and $level.Length -gt $top.Length) {
        $linked = $true
        try { $linked = [bool]([System.IO.File]::GetAttributes($level) -band [System.IO.FileAttributes]::ReparsePoint) } catch { }
        if ($linked) { throw "a pasta $level e um link ou nao pode ser lida" }
        $level = [System.IO.Path]::GetDirectoryName($level)
    }
    return $full
}

function Test-OwnedPath([string]$Path, [string]$Base) {
    # A program or script of this install: the first name below $Base decides, compared whole and without wildcards.
    if (-not (Test-InsideRoot $Path $Base)) { return $false }
    return (Get-FullPath $Path).Substring((Get-FullPath $Base).Length + 1).Split('\')[0] -match (Get-OwnedItemPattern)
}

function Get-CommandWords([string]$CommandLine) {
    return @([regex]::Matches($CommandLine, '(?:"[^"]*"?|[^\s"])+') | ForEach-Object { $_.Value.Replace('"', '') })
}

function Test-OwnProcess($Process, [string]$Base) {
    # The process runs a program of this install, or a host (PowerShell, Script Host, uv) opened to run one of its scripts.
    # A path of ours in any other argument proves nothing: an editor or a backup may have it open.
    if (Test-OwnedPath $Process.ExecutablePath $Base) { return $true }
    $words = @(Get-CommandWords $Process.CommandLine)
    if ($words.Count -eq 0) { return $false }
    # The Python of a venv shows the image of the base Python, and the path of the venv only as its first word.
    if (Test-OwnedPath $words[0] $Base) { return $true }
    $image = if ($Process.ExecutablePath) { [string]$Process.ExecutablePath } else { $words[0] }
    $hostName = ($image -split '[\\/]')[-1] -replace '\.exe$', ''
    for ($i = 1; $i -lt $words.Count; $i++) {
        $word = $words[$i]
        $next = if ($i + 1 -lt $words.Count) { $words[$i + 1] } else { '' }
        if ($hostName -match '^(powershell|pwsh)$') {
            if ($word -match '^[-/](c|command|e|ec|enc|encodedcommand)$') { return $false }
            if ($word -match '^[-/]f(i|il|ile)?$') { return (Test-OwnedPath $next $Base) }
            # The first word that is neither an option nor the value of one starts what the host runs: the rest is its own.
            if ($word -match '^[-/](ex[a-z]*|ep|w[a-z]*|v[a-z]*|o[a-z]*|if|inp[a-z]*|psc[a-z]*|config[a-z]*|settings[a-z]*|cus[a-z]*)$') { $i++ }
            elseif ($word -notmatch '^[-/]') { return $false }
        } elseif ($hostName -match '^[wc]script$') {
            if (-not $word.StartsWith('/')) { return (Test-OwnedPath $word $Base) }
        } elseif ($hostName -eq 'uv') {
            if ($word -eq '--project') { return (Test-OwnedPath $next $Base) }
        } else { return $false }
    }
    return $false
}
# --- install-rules.ps1: end ---
