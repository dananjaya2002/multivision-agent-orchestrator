$ErrorActionPreference = 'Stop'
$hook = Join-Path $PSScriptRoot '..\src\hook.cjs'
if (-not (Test-Path -LiteralPath $hook -PathType Leaf)) { Write-Error 'Herdr hook.cjs is missing'; exit 1 }
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$hookInput = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($hookInput)) { Write-Error 'Codex hook stdin was empty'; exit 1 }
$hookInput | & 'C:\Program Files\nodejs\node.exe' $hook 'start'
exit $LASTEXITCODE
