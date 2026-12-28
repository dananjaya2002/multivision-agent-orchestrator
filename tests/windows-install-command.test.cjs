'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { windowsInstallCommand } = require('../windows/native-cli/install-command.cjs');

const release = { version: '1.0.0-beta.1', sha256: 'a'.repeat(64), signerThumbprint: 'b'.repeat(40) };

test('generates one command for the immutable release without script evaluation', () => {
  const command = windowsInstallCommand(release);
  assert.match(command, /https:\/\/multivision\.sdkonline\.dev\/releases\/1\.0\.0-beta\.1\/MultiVision-Setup\.exe/);
  assert.doesNotMatch(command, /[\r\n]|ExecutionPolicy|Invoke-Expression|\biex\b/i);
});

test('refuses incomplete metadata and unsafe version strings', () => {
  for (const fields of [
    { version: '../1.0.0' }, { version: "1.0.0'; Write-Host bad" }, { version: '1.0.0\n' },
    { sha256: undefined }, { sha256: 'z'.repeat(64) }, { signerThumbprint: 'short' },
  ]) {
    assert.throws(() => windowsInstallCommand({ ...release, ...fields }));
  }
});

for (const [mode, expected] of [
  ['good', 'DOWNLOAD,HASH,SIGNATURE,INSTALL,CLEANUP'],
  ['download-error', 'DOWNLOAD,CLEANUP,ERROR'],
  ['wrong-hash', 'DOWNLOAD,HASH,CLEANUP,ERROR'],
  ['bad-signature', 'DOWNLOAD,HASH,SIGNATURE,CLEANUP,ERROR'],
  ['wrong-signer', 'DOWNLOAD,HASH,SIGNATURE,CLEANUP,ERROR'],
  ['install-error', 'DOWNLOAD,HASH,SIGNATURE,INSTALL,CLEANUP,ERROR'],
]) {
  test(`Windows PowerShell download command: ${mode}`, { skip: process.platform !== 'win32' }, () => {
    // Replace all external operations: no downloads, file writes, or installer runs.
    const script = `
      $mode = '${mode}'
      $events = [System.Collections.Generic.List[string]]::new()
      function Invoke-WebRequest { param([switch]$UseBasicParsing,$Uri,$OutFile,$ErrorAction)
        $events.Add('DOWNLOAD'); if ($mode -eq 'download-error') { throw 'download failed' } }
      function Get-FileHash { param($LiteralPath,$Algorithm,$ErrorAction)
        $events.Add('HASH'); @{Hash = if ($mode -eq 'wrong-hash') {'wrong'} else {'${release.sha256}'}} }
      function Get-AuthenticodeSignature { param($LiteralPath,$ErrorAction)
        $events.Add('SIGNATURE')
        @{ Status = if ($mode -eq 'bad-signature') {'NotSigned'} else {'Valid'}
           SignerCertificate = @{Thumbprint = if ($mode -eq 'wrong-signer') {'wrong'} else {'${release.signerThumbprint}'}} } }
      function Start-Process { param($FilePath,$ArgumentList,[switch]$Wait,[switch]$PassThru,$ErrorAction)
        if ($ArgumentList -ne 'install' -or !$Wait) { throw 'Unexpected arguments' }
        $events.Add('INSTALL'); @{ExitCode = if ($mode -eq 'install-error') {1} else {0}} }
      function Test-Path { param($LiteralPath) $true }
      function Remove-Item { param($LiteralPath,[switch]$Force) $events.Add('CLEANUP') }
      try { ${windowsInstallCommand(release)} } catch { $events.Add('ERROR') }
      $events -join ','
    `;
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', timeout: 15000 });
    assert.equal(ps.status, 0, ps.error?.message || ps.stderr);
    assert.equal(ps.stdout.trim(), expected);
  });
}
