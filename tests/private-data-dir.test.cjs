'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { securePrivateDataDir } = require('./helpers/private-data-dir.cjs');

test('Windows fixture rejects an outside target before creating it', { skip: process.platform !== 'win32' }, t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'private-boundary-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const target = path.join(parent, 'link', 'must-not-exist');
  // The source checkout may itself be inside os.tmpdir(). Choose a genuine
  // outside fixture, and only remove the two directories this test creates.
  const outside = fs.mkdtempSync(path.join(path.dirname(fs.realpathSync.native(os.tmpdir())), 'private-boundary-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(parent, 'link'), 'junction');
  assert.throws(() => securePrivateDataDir(target), /outside a disposable test directory/);
  assert.equal(fs.existsSync(path.join(outside, 'must-not-exist')), false);
});
