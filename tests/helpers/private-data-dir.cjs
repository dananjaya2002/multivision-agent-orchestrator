'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

function securePrivateDataDir(directory) {
  if (process.platform !== 'win32') return;
  const tempRoot = fs.realpathSync.native(os.tmpdir());
  const check = target => {
    const relative = path.relative(tempRoot, target);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('Refusing to change ACLs outside a disposable test directory');
    }
  };
  let existing = path.resolve(directory);
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw new Error('Refusing to change ACLs outside a disposable test directory');
    existing = parent;
  }
  check(fs.realpathSync.native(existing));
  fs.mkdirSync(directory, { recursive: true });
  const resolved = fs.realpathSync.native(directory);
  check(resolved);

  const systemRoot = process.env.SystemRoot || process.env.windir;
  if (!systemRoot) throw new Error('Windows system directory is unavailable in test fixture');
  const whoami = path.join(systemRoot, 'System32', 'whoami.exe');
  const icacls = path.join(systemRoot, 'System32', 'icacls.exe');
  const identity = cp.execFileSync(whoami, ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  const ownerSid = identity.trim().split(',').at(-1)?.replaceAll('"', '').trim();
  if (!/^S-1-5-21-(?:\d+-){2}\d+-\d+$/.test(ownerSid || '')) throw new Error('Cannot resolve Windows test owner SID');
  cp.execFileSync(icacls, [
    resolved,
    '/inheritance:r',
    '/grant:r',
    `*${ownerSid}:(OI)(CI)(F)`,
    '*S-1-5-18:(OI)(CI)(F)',
    '*S-1-5-32-544:(OI)(CI)(F)',
    '/C',
  ], { encoding: 'utf8', windowsHide: true });
}

module.exports = { securePrivateDataDir };
