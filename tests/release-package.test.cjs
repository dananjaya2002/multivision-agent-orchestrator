'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { assertPackagePaths, assertPackageContents, assertRecoveryIncluded } = require('../windows/native-cli/package-audit.cjs');
const root = path.join(__dirname, '..');

test('offline npm archive excludes private tooling and has self-contained packaged docs', t => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-package-audit-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  const npmCli = process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const useNode = fs.existsSync(npmCli);
  assert.ok(useNode || process.platform !== 'win32', 'npm CLI must be available to check the Windows package');
  const args = ['pack', '--dry-run', '--json', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', cache];
  const [archive] = JSON.parse(cp.execFileSync(useNode ? process.execPath : 'npm',
    useNode ? [npmCli, ...args] : args, { cwd: root, encoding: 'utf8' }));
  const paths = archive.files.map(entry => entry.path);
  const manifest = require('../package.json');
  const lock = require('../package-lock.json');
  assert.equal(archive.name, manifest.name);
  assert.equal(archive.version, manifest.version);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(manifest.private, true);
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(lock.packages[''].license, manifest.license);
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) assert.ok(paths.includes(name), name);
  for (const expected of ['README.md', 'src/cli.cjs', 'src/mcp-server.cjs', 'src/hook.cjs',
    'src/worker-bridge.cjs', 'docs/AGENT-GUIDE.md', 'windows/native-cli/README.md',
    'src/runtimes/runtime-contract.cjs','src/runtimes/codex-discovery.cjs','src/runtimes/codex-executable.cjs',
    'src/runtimes/directory-runtime-policy.cjs','src/setup/capability-probe-registry.cjs',
    'src/setup/codex-capability-probe.cjs','src/setup/opencode-capability-probe.cjs','src/runtimes/native-runtime-discovery.cjs','src/windows-path-environment.cjs']) assert.ok(paths.includes(expected), expected);
  assert.ok(!paths.includes('docs/AGENT-CONFIGURATION.md'));
  assert.deepEqual(paths.filter(name => name.startsWith('windows/')), ['windows/native-cli/README.md']);
  for (const legacy of ['src/diagnose-hooks.cjs', 'src/repair-hooks.cjs']) assert.ok(!paths.includes(legacy), legacy);
  for(const asset of ['app.js','inventory.js','style.css','product.css','index.html','favicon.svg','owner-review.cjs']){
    assert.ok(paths.includes('dashboard/'+asset),asset);
  }
  assertPackageContents(root, paths);
  assertRecoveryIncluded(paths);
});

test('standalone package audit rejects missing recovery code', () => {
  assert.throws(() => assertRecoveryIncluded(['src/reconcile-exited-worker.cjs']), /src\/team-recovery\.cjs/);
  assert.throws(() => assertRecoveryIncluded(['src/team-recovery.cjs']), /src\/reconcile-exited-worker\.cjs/);
  assert.throws(() => assertRecoveryIncluded(['src/team-recovery.cjs','src/reconcile-exited-worker.cjs']), /src\/tasks\/workflow-cleanup\.cjs/);
});

test('release audit rejects local state, private tooling and unsafe archive entries', () => {
  for (const name of ['src/vault-note.cjs', 'windows/herdr-vault-note.rules', 'organization.local.json',
    '.env.dev', 'data/clients/client.json', 'reports/report.md', '../outside', 'C:/outside', 'APP\\FILE']) {
    assert.throws(() => assertPackagePaths([name]), /private path/);
  }
  assert.throws(() => assertPackagePaths(['Readme.md', 'README.md']), /private path/);
});

test('release audit fails on missing packaged documents, real-looking user paths and email addresses', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-package-content-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'README.md');
  fs.writeFileSync(file, '[Guide](missing.md)');
  assert.throws(() => assertPackageContents(dir, ['README.md']), /cannot resolve/);
  for (const sample of [
    String.raw`Machine-local folder: C:\Users\fixture-owner\Documents`,
    'Machine-local folder: /home/fixture-owner/docs',
    'Non-placeholder contact: author@fixture-mail.dev'
  ]) {
    fs.writeFileSync(file, sample);
    assert.throws(() => assertPackageContents(dir, ['README.md']), /Review private text/);
  }
  fs.writeFileSync(file, 'Portable example: maintainer@example.com and %LOCALAPPDATA%.');
  assert.doesNotThrow(() => assertPackageContents(dir, ['README.md']));
});
