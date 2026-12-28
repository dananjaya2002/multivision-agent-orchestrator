# Internal scheduler adapter for the reviewed MultiVision CLI lifecycle.
param(
    [Parameter(Mandatory)][ValidateSet('inspect','install','enable','remove')][string]$Action,
    [Parameter(Mandatory)][string]$Node,
    [string]$ExpectedRevision,
    [string]$OwnedDefinition
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = Split-Path -Parent $PSScriptRoot
$name = 'Herdr Session Orchestrator - Idle Cleanup'
$taskPath = '\'
$description = 'MultiVision CLI managed cleanup'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$script = Join-Path $PSScriptRoot 'Cleanup.js'
$cli = Join-Path $root 'src\cli.cjs'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$arguments = '//B //Nologo "'+$script+'" "'+$Node+'" "'+$cli+'"'

foreach ($file in @($Node,$script,$cli,$wscript)) {
    if ($file -notmatch '^[A-Za-z]:\\' -or $file -match '["%\r\n]' -or
        -not (Test-Path -LiteralPath $file -PathType Leaf)) {
        throw 'Invalid MultiVision cleanup executable or script path.'
    }
}

function Get-DefinitionHash([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

function Get-SetupTask {
    $found = @(Get-ScheduledTask | Where-Object { $_.TaskPath -eq $taskPath -and $_.TaskName -eq $name })
    if ($found.Count -eq 0) { return @{state='absent'; revision='absent'; running=$false} }
    if ($found.Count -ne 1) { throw 'Ambiguous MultiVision cleanup task.' }
    $task = $found[0]
    $xml = Export-ScheduledTask -TaskPath $taskPath -TaskName $name
    $definition = [xml]$xml
    $namespace = [Xml.XmlNamespaceManager]::new($definition.NameTable)
    $namespace.AddNamespace('t','http://schemas.microsoft.com/windows/2004/02/mit/task')
    $enabled = $definition.SelectSingleNode('/t:Task/t:Settings/t:Enabled',$namespace)
    # Repair may restore the task-level enabled flag. Every other XML field is checked.
    if ($enabled) { $enabled.InnerText = 'true' }
    $hash = Get-DefinitionHash $definition.OuterXml
    $owner = $task.Principal.UserId -eq $identity.Name -or $task.Principal.UserId -eq $identity.User.Value
    $trigger = @($task.Triggers)[0]
    $matchesRegistration = $task.Description -ceq $description -and $owner -and
        $task.Principal.LogonType -eq 'Interactive' -and $task.Principal.RunLevel -eq 'Limited' -and
        @($task.Actions).Count -eq 1 -and $task.Actions[0].Execute -ieq $wscript -and
        $task.Actions[0].Arguments -ceq $arguments -and $task.Actions[0].WorkingDirectory -ieq $root -and
        @($task.Triggers).Count -eq 1 -and $trigger.CimClass.CimClassName -eq 'MSFT_TaskTimeTrigger' -and
        $trigger.Repetition.Interval -eq 'PT5M' -and $task.Settings.MultipleInstances -eq 'IgnoreNew'
    $state = if ($matchesRegistration -and $OwnedDefinition -ceq $hash) { 'owned' } else { 'foreign' }
    return @{state=$state; revision=(Get-DefinitionHash $xml); definition=$hash; matchesRegistration=$matchesRegistration; running=($task.State -in 'Running','Queued'); disabled=($task.State -eq 'Disabled'); xml=$xml}
}

$current = Get-SetupTask
if ($Action -eq 'inspect') {
    $current | ConvertTo-Json -Compress
    return
}
if (-not $ExpectedRevision -or $current.revision -cne $ExpectedRevision) {
    throw 'Cleanup task changed after plan review.'
}
if ($Action -eq 'install') {
    if ($current.state -ne 'absent') { throw 'Cleanup task name is already in use.' }
    $taskAction = New-ScheduledTaskAction -Execute $wscript -Argument $arguments -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskPath $taskPath -TaskName $name -Description $description -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
    $registered = Get-SetupTask
    if (-not $registered.matchesRegistration) { throw 'Registered cleanup task could not be verified. Review it manually.' }
    @{definition=$registered.definition} | ConvertTo-Json -Compress
    return
} elseif ($Action -eq 'enable') {
    if ($current.state -ne 'owned' -or -not $current.disabled) { throw 'Cleanup task is foreign or already enabled.' }
    Enable-ScheduledTask -TaskPath $taskPath -TaskName $name | Out-Null
} else {
    if ($current.state -ne 'owned' -or $current.running) { throw 'Cleanup task is foreign or running.' }
    Unregister-ScheduledTask -TaskPath $taskPath -TaskName $name -Confirm:$false
}
'{}'
