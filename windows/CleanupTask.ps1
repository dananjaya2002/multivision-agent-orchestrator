# No changes unless an explicit action is supplied. Run as the owner.
[CmdletBinding()]
param([ValidateSet('Plan','Check','Apply','Enable','Disable','Rollback')][string]$Action='Plan',
      [string]$Node=(Get-Command node.exe -ErrorAction Stop).Source,
      [string]$BackupPath,
      [ValidateSet('WSH','Native')][string]$Launcher='WSH',
      [switch]$Approved)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$taskName='Herdr Session Orchestrator - Idle Cleanup'
$launcherScript=Join-Path $PSScriptRoot 'Cleanup.js'
$cli=Join-Path $root 'src\cli.cjs'
$wscript=Join-Path $env:WINDIR 'System32\wscript.exe'
$account=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$arguments='//B //Nologo "'+$launcherScript+'" "'+$Node+'" "'+$cli+'"'
if($Launcher -eq 'Native'){
 $wscript=Join-Path $PSScriptRoot 'CleanupNative.exe'
 if(-not(Test-Path -LiteralPath $wscript -PathType Leaf)){throw 'Build CleanupNative.exe with Build-CleanupNative.ps1 first.'}
 $arguments='"'+$Node+'" "'+$cli+'"'
}
foreach($file in @($Node,$cli,$wscript)) {
 if(-not [IO.Path]::IsPathRooted($file) -or -not (Test-Path -LiteralPath $file -PathType Leaf) -or $file -match '["%\r\n]'){throw "Invalid executable or installation path: $file"}
}
if($Launcher -eq 'WSH' -and -not(Test-Path -LiteralPath $launcherScript -PathType Leaf)){throw 'Cleanup.js is missing'}
if($Action -eq 'Plan') {
 [pscustomobject]@{Task=$taskName;Execute=$wscript;Arguments=$arguments;WorkingDirectory=$root;Account=$account;Logon='Interactive';RunLevel='Limited';Interval='PT5M';Instances='IgnoreNew';Rollback='CleanupTask.ps1 -Action Rollback -BackupPath <export.xml> -Approved'}
 return
}
if($Action -eq 'Check') {
 $task=Get-ScheduledTask -TaskName $taskName
 $task.Actions | Select-Object Execute,Arguments,WorkingDirectory
 $task.Principal | Select-Object UserId,LogonType,RunLevel
 $task.Triggers | Select-Object StartBoundary,Repetition
 $task.Settings | Select-Object MultipleInstances,Hidden,ExecutionTimeLimit
 Get-ScheduledTaskInfo -TaskName $taskName
 return
}
if(-not $Approved){throw 'Review -Action Plan and obtain owner approval, then supply -Approved. No task was changed.'}
$existing=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($existing){
 $backupDir=Join-Path $root 'backups\scheduled-task'
 New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
 $export=Join-Path $backupDir ((Get-Date -Format 'yyyyMMdd-HHmmss-ffff')+'.xml')
 Export-ScheduledTask -TaskName $taskName | Set-Content -LiteralPath $export -Encoding Unicode
 Write-Host "Previous task exported: $export"
}
switch($Action){
 'Apply' {
  $taskAction=New-ScheduledTaskAction -Execute $wscript -Argument $arguments -WorkingDirectory $root
  $trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
  $principal=New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
  $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
 }
 'Enable' {Enable-ScheduledTask -TaskName $taskName | Out-Null}
 'Disable' {Disable-ScheduledTask -TaskName $taskName | Out-Null}
 'Rollback' {
  if(-not $BackupPath){throw 'Specify the previously exported XML with -BackupPath'}
  Register-ScheduledTask -TaskName $taskName -Xml (Get-Content -Raw -LiteralPath $BackupPath) -Force | Out-Null
 }
}
