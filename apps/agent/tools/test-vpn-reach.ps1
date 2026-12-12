<#
.SYNOPSIS
  Checks whether this PC can accept the phone's direct channel over a VPN (Tailscale) when away from home.

.DESCRIPTION
  Prints no secrets. It reports only:
    - the network category of the Tailscale adapter (must not be Public unless an inbound rule covers it);
    - the effective pc_direct_extra_ranges (environment variable first, then agent.toml);
    - whether an enabled inbound UDP allow rule exists for the agent's python;
    - PASS or FAIL.
  Exit code: 0 = PASS, 1 = FAIL.
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = '',
    [string]$AdapterPattern = '*Tailscale*',
    [string]$RangeNeeded = '100.64.0.0/10'
)

$ErrorActionPreference = 'Stop'

function Get-EffectiveRanges([string]$Path) {
    $fromEnv = [Environment]::GetEnvironmentVariable('UNIOVER_PC_DIRECT_EXTRA_RANGES')
    if ($fromEnv -and $fromEnv.Trim()) {
        return @($fromEnv -split '[,;\s]+' | Where-Object { $_ })
    }
    if (-not $Path) {
        $anchor = Join-Path $env:LOCALAPPDATA 'UniOver'
        $pointer = Join-Path $anchor 'location.txt'
        $root = $anchor
        if (Test-Path -LiteralPath $pointer) {
            $text = (Get-Content -LiteralPath $pointer -TotalCount 1)
            if ($text -and $text.Trim()) { $root = $text.Trim() }
        }
        $Path = Join-Path $root 'config\agent.toml'
    }
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    # Only the one key is read; no other line of the file is kept or printed.
    $line = Get-Content -LiteralPath $Path | Where-Object { $_ -match '^\s*pc_direct_extra_ranges\s*=' } | Select-Object -First 1
    if (-not $line) { return @() }
    return @([regex]::Matches($line, '\d{1,3}(?:\.\d{1,3}){3}/\d{1,2}|[0-9a-fA-F:]+/\d{1,3}') | ForEach-Object { $_.Value })
}

function Test-InboundUdpRule {
    $rules = @(Get-NetFirewallRule -Direction Inbound -Action Allow -Enabled True -ErrorAction SilentlyContinue)
    foreach ($rule in $rules) {
        $port = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $rule -ErrorAction SilentlyContinue
        if (-not $port -or $port.Protocol -ne 'UDP') { continue }
        $app = Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $rule -ErrorAction SilentlyContinue
        if ($app -and $app.Program -and $app.Program -match 'python') { return $true }
    }
    return $false
}

$failures = New-Object System.Collections.Generic.List[string]

$adapter = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -like $AdapterPattern -or $_.InterfaceDescription -like $AdapterPattern) -and $_.Status -eq 'Up' }) | Select-Object -First 1
$category = 'absent'
if ($adapter) {
    $profile = Get-NetConnectionProfile -InterfaceIndex $adapter.ifIndex -ErrorAction SilentlyContinue | Select-Object -First 1
    $category = if ($profile) { [string]$profile.NetworkCategory } else { 'unknown' }
}
Write-Output "tailscale_adapter_category: $category"
if (-not $adapter) { $failures.Add('no active Tailscale adapter') }

$ranges = @(Get-EffectiveRanges $ConfigPath)
$shown = if ($ranges.Count) { $ranges -join ',' } else { '(empty)' }
Write-Output "pc_direct_extra_ranges: $shown"
if ($ranges -notcontains $RangeNeeded) { $failures.Add("range $RangeNeeded not configured") }

$rule = Test-InboundUdpRule
Write-Output "inbound_udp_rule_for_agent: $rule"
if ($category -eq 'Public' -and -not $rule) { $failures.Add('adapter is Public and no inbound UDP rule exists') }

if ($failures.Count -eq 0) {
    Write-Output 'RESULT: PASS'
    exit 0
}
foreach ($f in $failures) { Write-Output "reason: $f" }
Write-Output 'RESULT: FAIL'
exit 1
