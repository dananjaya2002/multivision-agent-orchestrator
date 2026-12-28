# Codex invokes this wrapper under the user's normal PowerShell execution policy.
param(
    [Parameter(Mandatory)][ValidateSet('start','end')][string]$Event,
    [Parameter(Mandatory)][string]$Node
)
$ErrorActionPreference = 'Stop'
$hook = Join-Path $PSScriptRoot '..\src\hook.cjs'
if ($Node -notmatch '^[A-Za-z]:\\' -or -not (Test-Path -LiteralPath $Node -PathType Leaf) -or
    -not (Test-Path -LiteralPath $hook -PathType Leaf)) {
    throw 'MultiVision hook could not locate Node.js or its hook entry point.'
}
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$hookInput = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($hookInput)) { throw 'Codex hook stdin was empty.' }
$hookInput | & $Node $hook $Event
exit $LASTEXITCODE
