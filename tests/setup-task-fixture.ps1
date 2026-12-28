# Scheduler cmdlets are shadowed for this process. No native task is accessed.
$ErrorActionPreference = 'Stop'
$global:mvRemoved = $false
$root = Split-Path -Parent $PSScriptRoot
$nodeExe = (Get-Command node.exe).Source
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$global:mvTask = @{
    TaskName='Herdr Session Orchestrator - Idle Cleanup'; TaskPath='\'; State='Disabled'
    Description='MultiVision CLI managed cleanup'
    Principal=@{UserId=$account;LogonType='Interactive';RunLevel='Limited'}
    Actions=@(@{Execute=(Join-Path $env:SystemRoot 'System32\wscript.exe');WorkingDirectory=$root
        Arguments=('//B //Nologo "'+(Join-Path $root 'windows\Cleanup.js')+'" "'+$nodeExe+'" "'+(Join-Path $root 'src\cli.cjs')+'"')})
    Triggers=@(@{CimClass=@{CimClassName='MSFT_TaskTimeTrigger'};Repetition=@{Interval='PT5M'}})
    Settings=@{MultipleInstances='IgnoreNew'}
}
function Get-ScheduledTask { $global:mvTask }
function Export-ScheduledTask { param($TaskPath,$TaskName) $global:mvXml }
function Unregister-ScheduledTask { param($TaskPath,$TaskName,[switch]$Confirm) $global:mvRemoved=$true }
function Enable-ScheduledTask { param($TaskPath,$TaskName) throw 'Fixture must reject mutated definitions before enabling.' }
$adapter = Join-Path $root 'windows\SetupTask.ps1'
$baseline = '<Task xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task"><Actions><Exec><Command>cleanup</Command></Exec></Actions><Principals><Principal><UserId>owner</UserId></Principal></Principals><Triggers><TimeTrigger><StartBoundary>2026-01-01T10:00:00</StartBoundary></TimeTrigger></Triggers><Settings><Enabled>true</Enabled><Hidden>true</Hidden></Settings></Task>'
$global:mvXml = $baseline
$unowned = & $adapter -Action inspect -Node $nodeExe | ConvertFrom-Json
if ($unowned.state -ne 'foreign') { throw 'Same-name task without a receipt was adopted.' }
$receipt = $unowned.definition
$global:mvXml = $baseline.Replace('<Enabled>true','<Enabled>false')
$owned = & $adapter -Action inspect -Node $nodeExe -OwnedDefinition $receipt | ConvertFrom-Json
if ($owned.state -ne 'owned' -or -not $owned.disabled) { throw 'Task-level disable must remain repairable.' }
foreach ($replacement in @(@('>cleanup<','>other<'),@('>owner<','>other<'),@('10:00:00','11:00:00'),@('<Hidden>true','<Hidden>false'))) {
    $global:mvXml = $baseline.Replace($replacement[0],$replacement[1])
    $changed = & $adapter -Action inspect -Node $nodeExe -OwnedDefinition $receipt | ConvertFrom-Json
    if ($changed.state -ne 'foreign') { throw 'Changed task definition was accepted.' }
    foreach ($action in 'enable','remove') {
        try {
            & $adapter -Action $action -Node $nodeExe -OwnedDefinition $receipt -ExpectedRevision $changed.revision
            throw 'Changed task mutation unexpectedly completed.'
        } catch {
            if ($_.Exception.Message -notlike 'Cleanup task is foreign*') { throw }
        }
    }
}
if ($global:mvRemoved) { throw 'A fixture task was removed.' }
'Scheduler ownership fixture passed.'
