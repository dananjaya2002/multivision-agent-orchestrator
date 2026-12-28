# Removes only this orchestration integration; leaves state, reports, worktrees and old Herdr teams untouched.
param([switch]$KeepScheduledTask,[switch]$RemoveMcp)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$codexHome=if($env:CODEX_HOME){$env:CODEX_HOME}else{Join-Path $HOME '.codex'}
$hooksFile=Join-Path $codexHome 'hooks.json'
if(Test-Path -LiteralPath $hooksFile){
  Copy-Item -LiteralPath $hooksFile -Destination "$hooksFile.backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  $settings=Get-Content -Raw -LiteralPath $hooksFile | ConvertFrom-Json
  if($settings.hooks){
    foreach($event in @('SessionStart','SessionEnd')){
      $property=$settings.hooks.PSObject.Properties[$event]
      if($null -ne $property){
        # Remove only our handlers; keep unrelated handlers in mixed hook groups.
        $retained = @()
        foreach ($group in @($property.Value)) {
          if ($null -eq $group -or $null -eq $group.hooks) { $retained += $group; continue }
          $remaining = @($group.hooks | Where-Object {
            $command = [string]$_.command
            $command -notmatch 'HerdrHook-Session(Start|End)\.ps1' -and
            $command -notmatch 'Herdr-Session-Orchestrator[\\/]src[\\/]hook\.cjs'
          })
          if ($remaining.Count -gt 0) {
            $group.hooks = $remaining
            $retained += $group
          }
        }
        $property.Value = $retained
      }
    }
  }
  $hookJson=$settings|ConvertTo-Json -Depth 35
  [System.IO.File]::WriteAllText($hooksFile,$hookJson,(New-Object System.Text.UTF8Encoding($false)))
}
if($RemoveMcp){
  Write-Warning 'Removing Codex MCP server named herdr-session. Confirm that you have not repurposed this name.'
  & codex mcp remove herdr-session
}else{Write-Host 'MCP entry preserved; rerun with -RemoveMcp only after checking codex mcp list.'}
if(-not $KeepScheduledTask){& schtasks.exe /Delete /F /TN 'Herdr Session Orchestrator - Idle Cleanup'}
Write-Host 'Preserved all files and state. Restart Codex clients when convenient.'
