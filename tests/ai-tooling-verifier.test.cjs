'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, '.agents'), path.join(dir, '.agents'), { recursive: true });
  fs.cpSync(path.join(root, 'docs'), path.join(dir, 'docs'), { recursive: true });
  fs.copyFileSync(path.join(root, 'AGENTS.md'), path.join(dir, 'AGENTS.md'));
  return dir;
}
function verify(dir) {
  return spawnSync(process.execPath, [path.join(dir, 'docs/development/verify-ai-tooling.cjs')], { encoding: 'utf8' });
}
test('verifier accepts the authorized inventories', t => {
  assert.equal(verify(fixture(t)).status, 0);
});
test('verifier rejects unexpected and missing skill directories', t => {
  const dir = fixture(t);
  const skills = path.join(dir, '.agents/skills');
  fs.mkdirSync(path.join(skills, 'unauthorized'));
  assert.notEqual(verify(dir).status, 0);
  fs.rmSync(path.join(skills, 'unauthorized'), { recursive: true });
  fs.rmSync(path.join(skills, 'multivision-release'), { recursive: true });
  assert.notEqual(verify(dir).status, 0);
});
test('verifier rejects modified vendored content', t => {
  const dir = fixture(t);
  fs.appendFileSync(path.join(dir, '.agents/skills/tdd/SKILL.md'), '\nmodified\n');
  assert.match(verify(dir).stderr, /Content mismatch/);
});
test('verifier rejects invalid first-party metadata and references', t => {
  const dir = fixture(t);
  const file = path.join(dir, '.agents/skills/multivision-development/SKILL.md');
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, original.replace('name: multivision-development', 'name: wrong'));
  assert.notEqual(verify(dir).status, 0);
  fs.writeFileSync(file, original.replace('../../../docs/CODEBASE-MAP.md', '../../../docs/missing.md'));
  assert.notEqual(verify(dir).status, 0);
});
