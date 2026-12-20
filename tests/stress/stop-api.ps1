# Stops the API started by start-api.ps1 (process tree of the PID in the pid file).
param([string]$PidFile = "$env:TEMP\uo-stress-api.pid")
if (Test-Path $PidFile) { $id = [int](Get-Content $PidFile); taskkill /PID $id /T /F | Out-Null; Remove-Item $PidFile }
