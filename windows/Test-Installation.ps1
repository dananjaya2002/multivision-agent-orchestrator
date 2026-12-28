$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
& node (Join-Path $root 'src\cli.cjs') doctor
Write-Host "`nMCP registration:" -ForegroundColor Cyan
& codex mcp list
Write-Host "`nCleanup task:" -ForegroundColor Cyan
& schtasks.exe /Query /TN 'Herdr Session Orchestrator - Idle Cleanup'
Write-Host "`nStart a NEW normal Codex chat, ask it to list tools, then explicitly request a read-only orchestrated review." -ForegroundColor Cyan

Write-Host "\nSession hooks (sanitized diagnostic):" -ForegroundColor Cyan
& node (Join-Path $root 'src\diagnose-hooks.cjs')
