# Requires Windows PowerShell 5.1 or PowerShell 7. Run as your normal Windows user.
param([switch]$SkipScheduledTask,[switch]$SkipMcp,[switch]$SkipHooks,[switch]$SkipApprovalRules,[switch]$ApproveScheduledTask)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$nodeCommand = Get-Command node.exe -ErrorAction Stop
$node = $nodeCommand.Source
$codexCommand = Get-Command codex -ErrorAction Stop
$herdrCommand = Get-Command herdr -ErrorAction Stop
$version = & $node --version
Write-Host "Node: $version" -ForegroundColor Cyan
Write-Host "Codex: $($codexCommand.Source)" -ForegroundColor Cyan
Write-Host "Herdr: $($herdrCommand.Source)" -ForegroundColor Cyan
$major = [int]([regex]::Match($version,'^v(\d+)').Groups[1].Value)
if ($major -lt 20) { throw 'Node.js v20 or later is required.' }
$cfg = Get-Content -Raw -LiteralPath (Join-Path $root 'organization.json') | ConvertFrom-Json
foreach ($project in $cfg.projects) {
    if (-not (Test-Path -LiteralPath $project.path -PathType Container)) {
        Write-Warning "Project path missing, update organization.json: $($project.key) -> $($project.path)"
    }
}
if (-not $SkipMcp) {
    # The Codex CLI and VS Code extension read the same MCP configuration.
    $list = (& codex mcp list | Out-String)
    if ($list -match '(?m)^herdr-session\s') {
        Write-Warning "MCP 'herdr-session' already exists. Leaving it unchanged. Check 'codex mcp list'; if its path is old, remove/readd it manually."
    } else {
        $bridge = Join-Path $root 'src\mcp-server.cjs'
        & codex mcp add herdr-session -- $node $bridge
        if ($LASTEXITCODE -ne 0) { throw 'codex mcp add failed; no further changes.' }
        Write-Host "Registered local MCP server: herdr-session" -ForegroundColor Green
    }
}
if (-not $SkipHooks) {
    # Rebuild only our hook entries; preserve unrelated hooks and back up hooks.json.
    # v4.0 used a quoted executable command that could fail under Windows shells.
    $repair = Join-Path $root 'src\repair-hooks.cjs'
    & $node $repair
    if ($LASTEXITCODE -ne 0) { throw 'Herdr hook repair failed. Existing hooks.json was not intentionally overwritten.' }
    Write-Host 'Repaired SessionStart and SessionEnd hook wrappers.' -ForegroundColor Green
}
if (-not $SkipApprovalRules) {
    & (Join-Path $PSScriptRoot 'Install-ApprovalRules.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Herdr broker approval policy installation failed.' }
}
if (-not $SkipScheduledTask) {
    & (Join-Path $PSScriptRoot 'CleanupTask.ps1') -Action Plan -Node $node
    if($ApproveScheduledTask){& (Join-Path $PSScriptRoot 'CleanupTask.ps1') -Action Apply -Node $node -Approved}
    else{Write-Warning 'Scheduled task unchanged. Review CleanupTask.ps1 -Action Plan; after owner approval run -Action Apply -Approved.'}
}
Write-Host "`nInstallation finished. Run node src\diagnose-hooks.cjs, then review the new hooks with /hooks in Codex. Restart Codex CLI and VS Code's Codex extension." -ForegroundColor Cyan
Write-Host "Run: node `"$(Join-Path $root 'src\cli.cjs')`" doctor"
Write-Host 'Do not uninstall/close existing Herdr workspaces until you have checked their reports.'
