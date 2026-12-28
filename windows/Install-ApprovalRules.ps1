# Run as your normal Windows user. Install an *isolated* Codex policy for the reviewed broker only.
# Does not edit other .rules files, disable prompts, or change Herdr server elevation.
param([switch]$SkipCheck)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$broker = (Resolve-Path -LiteralPath (Join-Path $root 'src\worker-bridge.cjs')).Path
$nodeCommand = Get-Command node.exe -ErrorAction Stop
$codexCommand = Get-Command codex -ErrorAction Stop
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
$rulesDir = Join-Path $codexHome 'rules'
New-Item -ItemType Directory -Path $rulesDir -Force | Out-Null
$ruleFile = Join-Path $rulesDir 'herdr-broker.rules'
if(Test-Path -LiteralPath $ruleFile) {
  $backup = "$ruleFile.backup-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  Copy-Item -LiteralPath $ruleFile -Destination $backup -ErrorAction Stop
  Write-Host "Backed up prior broker rules: $backup"
}

$escBroker = $broker.Replace('\', '\\')
$binaries = @('node', 'node.exe', $nodeCommand.Source) | Select-Object -Unique
$content = "# Herdr v4.2 - stable role broker. Do NOT allow arbitrary herdr agent prompt.`r`n"
$content += "# Security relies on reviewed bridge validation and protecting worker-bridge.cjs from untrusted edits.`r`n"
foreach($bin in $binaries){
  $escapedBin=$bin.Replace('\', '\\')
  $content += @"

prefix_rule(
    pattern = ["$escapedBin", "$escBroker", ["list", "status", "read", "delegate", "catalog", "request"]],
    decision = "allow",
    justification = "Use only the reviewed Herdr broker, which validates session ownership and assigned roles."
)
"@
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($ruleFile, $content, $utf8NoBom)
Write-Host "Wrote scoped broker rule file: $ruleFile" -ForegroundColor Green
if(-not $SkipCheck) {
  function Assert-Allow([string[]]$Invocation) {
    $result = & codex execpolicy check --pretty --rules $ruleFile -- @Invocation
    if($LASTEXITCODE -ne 0){ throw ('Execpolicy CLI check failed for: '+($Invocation -join ' ')) }
    $evaluation = ($result | Out-String) | ConvertFrom-Json
    if($evaluation.decision -ne 'allow'){ throw ('Execpolicy did not allow: '+($Invocation -join ' ')) }
  }
  Assert-Allow -Invocation @('node', $broker, 'list')
  Assert-Allow -Invocation @('node', $broker, 'read', 'engineer')
  Assert-Allow -Invocation @('node', $broker, 'delegate', 'qa', 'Review test coverage only')
  Assert-Allow -Invocation @('node', $broker, 'catalog')
  Assert-Allow -Invocation @('node', $broker, 'request', 'engineer', 'Read-only readiness check')
  $negative = & codex execpolicy check --pretty --rules $ruleFile -- herdr agent prompt arbitrary-agent 'Do something'
  $evalNegative = ($negative | Out-String) | ConvertFrom-Json
  if($evalNegative.decision -eq 'allow') { throw 'Unsafe direct Herdr agent prompt was allowed by the broker file!' }
  Write-Host 'Five allow cases passed; direct arbitrary Herdr prompt was not auto-approved by this file.' -ForegroundColor Green
}
Write-Warning 'Restart each CEO Codex session to load the new rules. Keep application writes, deployment and external access on their existing approval paths.'
Write-Warning 'If old rules explicitly require prompt/forbidden, the most restrictive matching rule wins. Inspect those rules before removal.'
