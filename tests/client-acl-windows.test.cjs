'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

test('Windows accepts owner-private credentials and refuses BUILTIN\\Users access', {
  skip: process.platform !== 'win32',
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hso-acl-security-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const project = path.join(root, 'repo');
  const data = path.join(root, 'data');
  fs.mkdirSync(project);
  fs.mkdirSync(data);
  const git = (...args) => cp.execFileSync('git.exe', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(project, 'app.js'), 'module.exports = 1;\n');
  git('add', 'app.js');
  git('commit', '-m', 'fixture');

  const systemRoot = process.env.SystemRoot || process.env.windir;
  const icacls = path.join(systemRoot, 'System32', 'icacls.exe');
  cp.execFileSync(icacls, [data, '/grant', '*S-1-5-32-545:(OI)(CI)(RX)', '/T', '/C'], { encoding: 'utf8', windowsHide: true });

  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const grantsUsersRead = target => {
    const output = cp.execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$acl=[IO.DirectoryInfo]::new($env:HSO_ACL_FIXTURE_PATH).GetAccessControl(); $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]); $found=@($rules | Where-Object { $_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and (($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0) -and $_.IdentityReference.Value -eq 'S-1-5-32-545' }).Count -gt 0; [pscustomobject]@{usersRead=$found}|ConvertTo-Json -Compress"], {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        SystemRoot: systemRoot,
        windir: systemRoot,
        PATH: process.env.PATH,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        PSModulePath: process.env.PSModulePath,
        HSO_ACL_FIXTURE_PATH: target,
      },
    });
    return JSON.parse(output.trim()).usersRead;
  };
  assert.equal(grantsUsersRead(data), true, 'fixture must have a BUILTIN\\Users read ACE');

  // The product creates a private child for a new installation. To test
  // rejection, make the actual existing credentials directory unsafe.
  const clients = path.join(data, 'clients');
  fs.mkdirSync(clients);
  assert.equal(grantsUsersRead(clients), true, 'existing credential directory must have an unsafe ACL');

  const previous = Object.fromEntries(['HSO_CONFIG', 'HSO_DATA_DIR', 'HSO_TEST_MODE', 'HERDR_ENV'].map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.HSO_CONFIG = path.join(root, 'config.json');
  process.env.HSO_DATA_DIR = data;
  process.env.HSO_TEST_MODE = '1';
  delete process.env.HERDR_ENV;
  fs.writeFileSync(process.env.HSO_CONFIG, JSON.stringify({
    maxActiveSpecialists: 2,
    idleWorkerMinutes: 30,
    ceoFirst: true,
    useModelOverrides: false,
    agents: ['ceo', 'engineer', 'qa'].map(role => ({ role, model: 'fixture', effort: 'low' })),
    projects: [{ key: 'fixture', path: project }],
  }));

  // Inject failures only in this disposable fixture. Any successful inspection
  // still runs the production PowerShell script against the real Windows ACL.
  const execFile = cp.execFileSync;
  let timeouts = 0;
  let checks = 0;
  t.mock.method(cp, 'execFileSync', (...args) => {
    if (args[2]?.env?.HSO_PRIVATE_ACL_PATH) {
      checks++;
      if (timeouts > 0) {
        timeouts--;
        throw Object.assign(new Error('Synthetic ACL inspection timeout'), { code: 'ETIMEDOUT' });
      }
    }
    return execFile(...args);
  });

  const auth = require('../src/client-auth.cjs');
  await assert.rejects(auth.enroll('fixture', 'read'), /ACL|permissions are not private/i);
  assert.equal(checks, 1, 'an actual unsafe ACL is not retried');
  timeouts = 1;
  await assert.rejects(auth.enroll('fixture', 'read'), /ACL|permissions are not private/i);
  assert.equal(checks, 3, 'an unsafe ACL still fails after a timeout and real retry');

  fs.rmSync(data, { recursive: true, force: true });
  fs.mkdirSync(data);
  require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
  timeouts = 2;
  const attemptsBefore = checks;
  await assert.rejects(auth.enroll('fixture', 'read'), /inspection timed out/i);
  assert.equal(checks - attemptsBefore, 2, 'only one retry after a timeout');
  assert.deepEqual(fs.readdirSync(path.join(data, 'clients')), [], 'unverified enrollment writes no credential');

  timeouts = 1;
  const profile = await auth.enroll('fixture', 'read');
  assert.equal(timeouts, 0, 'owner-private enrollment recovered from the transient timeout');
  assert.equal(auth.readCredential(profile.credential_file).id, profile.session_id);
  const credentialChangedAt = fs.statSync(profile.credential_file).ctimeMs;
  cp.execFileSync(icacls, [profile.credential_file, '/grant', '*S-1-5-32-545:R', '/C'], { encoding: 'utf8', windowsHide: true });
  assert.notEqual(fs.statSync(profile.credential_file).ctimeMs, credentialChangedAt, 'ACL change must invalidate the credential file cache');
  const acl = cp.execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    "$acl=[IO.FileInfo]::new($env:HSO_ACL_FIXTURE_PATH).GetAccessControl(); $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]); $found=@($rules | Where-Object { $_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and (($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0) -and $_.IdentityReference.Value -eq 'S-1-5-32-545' }).Count -gt 0; [pscustomobject]@{usersRead=$found}|ConvertTo-Json -Compress"], {
      encoding: 'utf8',
      windowsHide: true,
      env: { SystemRoot: systemRoot, windir: systemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP, HSO_ACL_FIXTURE_PATH: profile.credential_file },
    });
  assert.equal(JSON.parse(acl.trim()).usersRead, true, 'fixture credential must have a BUILTIN\\Users read ACE');
  assert.throws(() => auth.readCredential(profile.credential_file), /private local MCP client credential/i);
});
