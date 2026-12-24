# Fake Task Scheduler for tests. It shadows the real ScheduledTasks module through PSModulePath and
# keeps its tasks as files under $env:UNIOVER_FAKE_SCHEDULER_DIR, so every PowerShell process of a
# test sees the same tasks and nothing is ever registered on the machine.

function Get-FakeDir {
    if (-not $env:UNIOVER_FAKE_SCHEDULER_DIR) { throw 'UNIOVER_FAKE_SCHEDULER_DIR is not set' }
    [IO.Directory]::CreateDirectory($env:UNIOVER_FAKE_SCHEDULER_DIR) | Out-Null
    $env:UNIOVER_FAKE_SCHEDULER_DIR
}

function Get-FakeFile([string]$Name) {
    $sha = [Security.Cryptography.SHA1]::Create()
    $bytes = [Text.Encoding]::UTF8.GetBytes($Name.ToLowerInvariant())
    $hash = ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '')
    Join-Path (Get-FakeDir) "$hash.xml"
}

function Format-FakeSpan($Span) {
    if ($null -eq $Span) { return $null }
    $text = 'PT'
    $hours = [int][Math]::Floor($Span.TotalHours)
    if ($hours) { $text += "${hours}H" }
    if ($Span.Minutes) { $text += "$($Span.Minutes)M" }
    if ($Span.Seconds -or $text -eq 'PT') { $text += "$($Span.Seconds)S" }
    $text
}

function Assert-FakeText([string]$Text) {
    if ($Text -match '[\x00-\x08\x0B\x0C\x0E-\x1F]') { throw 'invalid character for the task XML' }
}

function Read-FakeTasks {
    $dir = Get-FakeDir
    foreach ($file in [IO.Directory]::GetFiles($dir, '*.xml')) { Import-Clixml -LiteralPath $file }
}

function New-ScheduledTaskAction {
    [CmdletBinding()] param([string]$Execute, [string]$Argument)
    # No validation here: the real Task Scheduler validates on Register/Set, not on New.
    [pscustomobject]@{ Execute = $Execute; Arguments = $Argument }
}

function New-ScheduledTaskTrigger {
    [CmdletBinding()] param(
        [switch]$AtLogOn, [switch]$Once, [string]$User, $At,
        $RepetitionInterval, $RepetitionDuration
    )
    $repetition = [pscustomobject]@{
        Interval = (Format-FakeSpan $RepetitionInterval)
        Duration = (Format-FakeSpan $RepetitionDuration)
    }
    [pscustomobject]@{ Kind = $(if ($AtLogOn) { 'Logon' } else { 'Once' }); Repetition = $repetition }
}

function New-ScheduledTaskSettingsSet {
    [CmdletBinding()] param(
        $ExecutionTimeLimit, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries,
        [string]$MultipleInstances, [switch]$StartWhenAvailable, [int]$RestartCount, $RestartInterval,
        [int]$Priority = 7
    )
    [pscustomobject]@{
        Priority = $Priority
        ExecutionTimeLimit = (Format-FakeSpan $ExecutionTimeLimit)
        MultipleInstances = $MultipleInstances
        RestartCount = $RestartCount
        RestartInterval = (Format-FakeSpan $RestartInterval)
    }
}

function Assert-FakePriority($Settings) {
    # The real scheduler refuses 0 and 1 to a standard user; tests choose the lowest value accepted.
    $lowest = if ($env:UNIOVER_FAKE_LOWEST_PRIORITY) { [int]$env:UNIOVER_FAKE_LOWEST_PRIORITY } else { 2 }
    if ($null -ne $Settings -and $null -ne $Settings.Priority -and [int]$Settings.Priority -lt $lowest) { throw 'access denied (0x80070005)' }
}

function New-ScheduledTaskPrincipal {
    [CmdletBinding()] param([string]$UserId, [string]$LogonType, [string]$RunLevel)
    [pscustomobject]@{ UserId = $UserId; LogonType = $LogonType; RunLevel = $RunLevel }
}

function Save-FakeTask([string]$Name, $Action, $Trigger, $Settings, $Principal, [string]$State, [string]$Description) {
    foreach ($item in @($Action)) { Assert-FakeText $item.Arguments }
    $task = [pscustomobject]@{
        TaskName = $Name
        Actions = @($Action)
        Triggers = @($Trigger)
        Settings = $Settings
        Principal = $Principal
        State = $State
        Description = $Description
    }
    Export-Clixml -LiteralPath (Get-FakeFile $Name) -InputObject $task -Depth 4
    $task
}

function Register-ScheduledTask {
    [CmdletBinding()] param(
        [string]$TaskName, $Action, $Trigger, $Principal, $Settings, [string]$Description, [switch]$Force
    )
    if ((Test-Path -LiteralPath (Get-FakeFile $TaskName)) -and -not $Force) {
        throw "task already exists: $TaskName"
    }
    Assert-FakePriority $Settings
    # Lets a test refuse spellings of a name (split by `;`), with the letters compared exactly.
    if ($env:UNIOVER_FAKE_REFUSE_NAME -and $TaskName -cin ($env:UNIOVER_FAKE_REFUSE_NAME -split ';')) { throw 'refused name' }
    # A name is one task whatever its letters: registering over it keeps the letters already stored.
    $stored = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($stored) { $TaskName = $stored.TaskName }
    Save-FakeTask $TaskName $Action $Trigger $Settings $Principal 'Ready' $Description
}

function Get-ScheduledTask {
    [CmdletBinding()] param([string]$TaskName)
    $all = @(Read-FakeTasks)
    if (-not $TaskName) { return $all }
    $found = @($all | Where-Object { $_.TaskName -like $TaskName })
    if ($found.Count -eq 0 -and -not [Management.Automation.WildcardPattern]::ContainsWildcardCharacters($TaskName)) {
        Write-Error "No MSFT_ScheduledTask objects found with property 'TaskName' equal to '$TaskName'"
        return
    }
    $found
}

function Set-ScheduledTask {
    [CmdletBinding()] param([string]$TaskName, $Action, $Trigger, $Settings, $InputObject)
    if ($null -ne $InputObject) {
        # The real Set-ScheduledTask has no -Description: the whole task object carries it.
        Assert-FakePriority $InputObject.Settings
        return Save-FakeTask $InputObject.TaskName $InputObject.Actions $InputObject.Triggers `
            $InputObject.Settings $InputObject.Principal $InputObject.State $InputObject.Description
    }
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    $new = if ($PSBoundParameters.ContainsKey('Action')) { $Action } else { $task.Actions }
    $trg = if ($PSBoundParameters.ContainsKey('Trigger')) { $Trigger } else { $task.Triggers }
    $set = if ($PSBoundParameters.ContainsKey('Settings')) { $Settings } else { $task.Settings }
    Assert-FakePriority $Settings
    $saved = Save-FakeTask $task.TaskName $new $trg $set $task.Principal $task.State $task.Description
    # Lets a test fail an update that is already written, so there is something to roll back.
    $refused = $env:UNIOVER_FAKE_REFUSE_AFTER_WRITE
    if ($refused -and "$($new.Arguments)".Contains($refused)) { throw 'refused after the write' }
    $saved
}

function Unregister-ScheduledTask {
    [CmdletBinding()] param([string]$TaskName, [bool]$Confirm = $true)
    $file = Get-FakeFile $TaskName
    if (-not (Test-Path -LiteralPath $file)) {
        Write-Error "No MSFT_ScheduledTask objects found with property 'TaskName' equal to '$TaskName'"
        return
    }
    Remove-Item -LiteralPath $file
}

function Set-FakeState([string]$TaskName, [string]$State) {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
    Save-FakeTask $task.TaskName $task.Actions $task.Triggers $task.Settings $task.Principal $State $task.Description
}

function Disable-ScheduledTask {
    [CmdletBinding()] param([string]$TaskName)
    Set-FakeState $TaskName 'Disabled'
}

function Enable-ScheduledTask {
    [CmdletBinding()] param([string]$TaskName)
    Set-FakeState $TaskName 'Ready'
}

Export-ModuleMember -Function New-ScheduledTask*, Register-ScheduledTask, Get-ScheduledTask,
    Set-ScheduledTask, Unregister-ScheduledTask, Disable-ScheduledTask, Enable-ScheduledTask
