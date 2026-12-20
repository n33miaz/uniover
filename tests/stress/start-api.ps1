# Starts the API hidden against the local stress Postgres. Usage: start-api.ps1 [-Port 5080] [-PidFile path]
param([switch]$RelaxLimits, [string]$Webroot = "", [int]$AccessMinutes = 0, [int]$Port = 5080, [string]$PidFile = "$env:TEMP\uo-stress-api.pid", [string]$LogFile = "$env:TEMP\uo-stress-api.log",
  [string]$Conn = "Host=localhost;Port=55432;Database=uniover;Username=uniover_app;Password=apppw;Maximum Pool Size=100")
$root = Resolve-Path "$PSScriptRoot\..\..\apps\api\src\UniOver.Host"
$psi = [Diagnostics.ProcessStartInfo]::new("dotnet", "run --no-build -c Release --project `"$root`"")
$psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
$psi.RedirectStandardOutput = $false
$e = $psi.Environment
$e["ASPNETCORE_ENVIRONMENT"] = $(if ($Webroot) { "Staging" } else { "Development" }); $e["ASPNETCORE_URLS"] = "http://127.0.0.1:$Port"
$e["ConnectionStrings__Default"] = $Conn
$e["Modules__Identity__Jwt__SigningKey"] = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("local-stress-signing-key-32bytes!!"))
$e["UNIOVER_OWNER_EMAIL"] = "stress-owner@example.test"; $e["UNIOVER_OWNER_PASSWORD"] = "StressTest-Pass-12345"
if ($Webroot) { $e["ASPNETCORE_WEBROOT"] = (Resolve-Path $Webroot).Path }
if ($AccessMinutes -gt 0) { $e["Modules__Identity__AccessMinutes"] = "$AccessMinutes" }
if ($RelaxLimits) {
  $e["Modules__Devices__Pairing__MaxActive"] = "1000"
  foreach ($n in 'login','refresh','pairing','connect','agent-token','commands','guest-invite','profile','qr-start','qr-poll','qr-decide','maintenance','health-ready','capacity','siri','pc-pointer','pc-input','pc-key-release','pc-rtc','pc-power','beacon','client-events') {
    $e["RateLimiting__${n}__Permitted"] = "1000000"
  }
}
$wr = if ($Webroot) { "--webroot `"" + (Resolve-Path $Webroot).Path + "`"" } else { "" }
$cmd = "/c dotnet run --no-build -c Release --project `"$root`" -- $wr > `"$LogFile`" 2>&1"
$psi.FileName = "cmd.exe"; $psi.Arguments = $cmd
$p = [Diagnostics.Process]::Start($psi); $p.Id | Set-Content $PidFile; "started cmd pid $($p.Id), log $LogFile"
