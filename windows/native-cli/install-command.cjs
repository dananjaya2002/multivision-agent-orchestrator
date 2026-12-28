'use strict';

// Generate the Download page's command from the final, signed release bytes.
// Keep the signer and checksum in the command, not in a second remote request.
function windowsInstallCommand({ version, sha256, signerThumbprint }) {
  const releaseVersion = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  if (typeof version !== 'string' || !releaseVersion.test(version) || /\s/.test(version)) {
    throw new Error('A release version is required');
  }
  for (const [value, length, label] of [
    [sha256, 64, 'SHA-256'],
    [signerThumbprint, 40, 'signer thumbprint'],
  ]) {
    if (typeof value !== 'string' || value.length !== length || /[^a-f0-9]/i.test(value)) {
      throw new Error(`A valid ${label} is required`);
    }
  }

  const url = `https://multivision.sdkonline.dev/releases/${version}/MultiVision-Setup.exe`;
  return [
    '& {',
    "$p = Join-Path ([IO.Path]::GetTempPath()) ('MultiVision-Setup-' + [guid]::NewGuid() + '.exe');",
    'try {',
    `Invoke-WebRequest -UseBasicParsing -Uri '${url}' -OutFile $p -ErrorAction Stop;`,
    `if ((Get-FileHash -LiteralPath $p -Algorithm SHA256 -ErrorAction Stop).Hash -ne '${sha256.toUpperCase()}') { throw 'MultiVision installer checksum mismatch.' };`,
    '$s = Get-AuthenticodeSignature -LiteralPath $p -ErrorAction Stop;',
    `if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Thumbprint -ne '${signerThumbprint.toUpperCase()}') { throw 'MultiVision installer signature or publisher is not trusted.' };`,
    "$r = Start-Process -FilePath $p -ArgumentList 'install' -Wait -PassThru -ErrorAction Stop;",
    "if ($r.ExitCode -ne 0) { throw ('MultiVision setup failed (exit ' + $r.ExitCode + ').') }",
    '} finally { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force } }',
    '}',
  ].join(' ');
}
module.exports = { windowsInstallCommand };
