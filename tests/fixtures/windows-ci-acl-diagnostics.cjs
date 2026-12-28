'use strict';

// Observational CI probe: synthetic objects only, no paths, SIDs, ACL text, or child output in logs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const objectNames = ['defaultDirectory', 'defaultFile', 'privateDirectory', 'privateFile'];
const aclScan = [
  "$ErrorActionPreference='Stop'",
  "$ProgressPreference='SilentlyContinue'",
  "$current=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$trusted=@($current,'S-1-5-18','S-1-5-32-544')",
  "$rights=[int][Security.AccessControl.FileSystemRights]::ReadData -bor [int][Security.AccessControl.FileSystemRights]::ChangePermissions -bor [int][Security.AccessControl.FileSystemRights]::TakeOwnership",
  "$result=[ordered]@{}",
  "foreach($label in @('defaultDirectory','defaultFile','privateDirectory','privateFile')){" +
    "$p=[Environment]::GetEnvironmentVariable('MV_ACL_'+$label);if(!$p){continue};try{" +
    "$acl=if([IO.Directory]::Exists($p)){[IO.DirectoryInfo]::new($p).GetAccessControl()}else{[IO.FileInfo]::new($p).GetAccessControl()};" +
    "$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;" +
    "$ownerKind=if($owner -eq $current){'current-user'}elseif($owner -eq 'S-1-5-32-544'){'administrators'}elseif($owner -eq 'S-1-5-18'){'system'}else{'other'};" +
    "$unsafe=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{" +
      "$_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and (($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0) -and (([int]$_.FileSystemRights -band $rights) -ne 0) -and ($trusted -notcontains $_.IdentityReference.Value)});" +
    "$result[$label]=@{owner=$ownerKind;unsafeExplicit=[bool]@($unsafe|Where-Object{!$_.IsInherited}).Count;unsafeInherited=[bool]@($unsafe|Where-Object{$_.IsInherited}).Count}" +
    "}catch{$result[$label]=@{error='acl-read-error'}}}",
  '$result | ConvertTo-Json -Compress',
].join(';');

function run(executable, args, env) {
  const result = spawnSync(executable, args, {
    env, encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 10000, maxBuffer: 65536,
  });
  const status = result.error?.code === 'ETIMEDOUT' ? 'timed-out' :
    result.error ? 'spawn-error' : result.status === 0 ? 'ok' : 'nonzero-exit';
  return { status, stdout: result.stdout };
}

function comparable(a, b) {
  return path.relative(a, b) === '' ? 'same' : 'different';
}

function canonicalization(p) {
  try { return comparable(fs.realpathSync(p), fs.realpathSync.native(p)); }
  catch { return 'unavailable'; }
}

function inspect(systemRoot, objects) {
  if (!systemRoot) return { status: 'system-root-unavailable' };
  // Limit the process environment to the same OS discovery inputs as production.
  const env = {
    SystemRoot: systemRoot, windir: systemRoot, PATH: process.env.PATH,
    TEMP: process.env.TEMP, TMP: process.env.TMP, PSModulePath: process.env.PSModulePath,
  };
  for (const name of objectNames) {
    if (objects[name]) env['MV_ACL_' + name] = objects[name];
  }
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', aclScan], env);
  if (result.status !== 'ok') return { status: result.status };
  try {
    const raw = JSON.parse(result.stdout.trim()), facts = {};
    for (const name of Object.keys(objects)) {
      const row = raw[name];
      if (row?.error === 'acl-read-error') facts[name] = { status: 'acl-read-error' };
      else {
        if (!['current-user', 'administrators', 'system', 'other'].includes(row?.owner) ||
            typeof row.unsafeExplicit !== 'boolean' || typeof row.unsafeInherited !== 'boolean') {
          return { status: 'invalid-output' };
        }
        facts[name] = { owner: row.owner, unsafeExplicit: row.unsafeExplicit, unsafeInherited: row.unsafeInherited };
      }
    }
    return { status: 'ok', facts };
  } catch { return { status: 'invalid-output' }; }
}

function main() {
  if (process.platform !== 'win32') return { status: 'skipped-non-windows' };
  const output = { status: 'observed', tempCanonicalization: canonicalization(os.tmpdir()) };
  let root, tempRoot;
  try {
    tempRoot = fs.realpathSync.native(os.tmpdir());
    if (process.env.RUNNER_TEMP) {
      try { output.runnerTemp = comparable(tempRoot, fs.realpathSync.native(process.env.RUNNER_TEMP)); }
      catch { output.runnerTemp = 'unavailable'; }
    }
    root = fs.mkdtempSync(path.join(tempRoot, 'mv-ci-acl-'));
    output.fixtureCanonicalization = canonicalization(root);
    const objects = {};
    const makePair = (kind, data) => {
      const directory = path.join(data, 'clients');
      fs.mkdirSync(directory, { recursive: true });
      const file = path.join(directory, 'synthetic.json');
      fs.writeFileSync(file, '{}\n', { flag: 'wx' });
      objects[kind + 'Directory'] = directory;
      objects[kind + 'File'] = file;
    };
    makePair('default', path.join(root, 'default'));
    const privateDir = path.join(root, 'private');
    const helper = path.join(__dirname, '../helpers/private-data-dir.cjs');
    // Keep any filesystem/ACL tool error output out of the CI log.
    const preparation = run(process.execPath, [
      '-e', 'require(process.argv[1]).securePrivateDataDir(process.argv[2])', helper, privateDir,
    ], {
      SystemRoot: process.env.SystemRoot, windir: process.env.windir, PATH: process.env.PATH,
      TEMP: process.env.TEMP, TMP: process.env.TMP,
    });
    output.privatePreparation = preparation.status;
    if (preparation.status === 'ok') makePair('private', privateDir);
    output.inspection = inspect(process.env.SystemRoot || process.env.windir, objects);
  } catch { output.status = 'fixture-error'; }
  finally {
    if (root) {
      try {
        const target = fs.realpathSync.native(root);
        if (comparable(root, target) !== 'same' || comparable(path.dirname(target), tempRoot) !== 'same' ||
            !path.basename(target).startsWith('mv-ci-acl-') || !fs.lstatSync(root).isDirectory()) {
          output.cleanup = 'refused';
        } else {
          fs.rmSync(target, { recursive: true, force: true });
          output.cleanup = 'removed';
        }
      } catch { output.cleanup = 'failed'; }
    }
  }
  return output;
}

const result = main();
console.log(JSON.stringify(result));
// Diagnostics do not decide whether ACL security passes; the existing suite still owns that gate.
// A cleanup refusal is an operational failure, not merely an ACL observation.
if (result.cleanup === 'refused' || result.cleanup === 'failed') process.exitCode = 1;
