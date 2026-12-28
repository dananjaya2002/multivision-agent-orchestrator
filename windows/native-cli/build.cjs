'use strict';

// Build a private Windows setup executable from the same allowlisted npm payload.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const pkg = require('../../package.json');
const { assertPackagePaths, assertPackageContents, assertRecoveryIncluded } = require('./package-audit.cjs');

function run(file, args, options = {}) {
  return cp.execFileSync(file, args, { cwd: root, encoding: 'utf8', ...options });
}
function build() {
  const [runtimeDir, nodeSha256] = process.argv.slice(2);
  if (process.platform !== 'win32' || !runtimeDir || !/^[a-f0-9]{64}$/i.test(nodeSha256 || '')) {
    throw new Error('Usage on Windows: node windows/native-cli/build.cjs <verified-node-directory> <node.exe-sha256>');
  }
  if (process.argv.length !== 4) throw new Error('Unexpected build arguments.');
  const revision = run('git', ['rev-parse', 'HEAD']).trim();
  const assertCleanSource = () => {
    if (run('git', ['status', '--porcelain', '--untracked-files=all']).trim() ||
        run('git', ['rev-parse', 'HEAD']).trim() !== revision) {
      throw new Error('Build from a clean checkout at the reviewed revision.');
    }
  };
  assertCleanSource();
  const windows = process.env.SystemRoot;
  const csc = path.join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const framework = path.dirname(csc);
  const npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const tar = path.join(windows, 'System32', 'tar.exe');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'multivision-windows-setup-'));
  try {
    const payload = path.join(work, 'payload');
    const runtime = path.join(payload, 'runtime');
    const app = path.join(payload, 'app');
    fs.mkdirSync(runtime, { recursive: true });
    fs.mkdirSync(app);
    for (const file of ['node.exe', 'LICENSE']) {
      fs.copyFileSync(path.join(path.resolve(runtimeDir), file), path.join(runtime, file), fs.constants.COPYFILE_EXCL);
    }
    const node = path.join(runtime, 'node.exe');
    const hash = createHash('sha256').update(fs.readFileSync(node)).digest('hex');
    if (hash !== nodeSha256.toLowerCase()) throw new Error('Node executable SHA-256 does not match.');
    if (!/^v24\./.test(run(node, ['--version']).trim())) throw new Error('Use a verified Node.js 24 runtime.');

    const packed = JSON.parse(run(process.execPath, [npm, 'pack', '--json', '--offline', '--ignore-scripts',
      '--no-audit', '--no-fund', '--cache', path.join(work, 'npm-cache'), '--pack-destination', work]));
    const archive = packed[0];
    if (packed.length !== 1 || archive.name !== pkg.name || archive.version !== pkg.version ||
        archive.filename !== path.basename(archive.filename) || !Array.isArray(archive.files)) {
      throw new Error('Unexpected npm archive contents.');
    }
    const packedPaths = archive.files.map(file => file.path);
    assertPackagePaths(packedPaths);
    assertRecoveryIncluded(packedPaths);
    const tracked = new Set(run('git', ['ls-files', '-z']).split('\0'));
    if (packedPaths.some(name => !tracked.has(name))) throw new Error('The npm archive contains untracked files.');
    assertCleanSource();
    run(tar, ['-xf', path.join(work, archive.filename), '--strip-components', '1', '-C', app]);
    assertPackageContents(app, packedPaths);
    const installed = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
    if (installed.name !== pkg.name || installed.version !== pkg.version ||
        installed.bin?.multivision !== 'src/cli.cjs') throw new Error('Unexpected CLI package metadata.');
    fs.writeFileSync(path.join(app, 'release-build.json'), JSON.stringify({
      version: installed.version, revision, npmIntegrity: archive.integrity, nodeSha256: hash
    }, null, 2) + '\n', { flag: 'wx' });

    const launcher = path.join(payload, 'multivision.exe');
    const compile = (file, out, flags = []) => run(csc, ['/nologo', '/target:exe', '/platform:x64', '/optimize+',
      '/out:' + out, ...flags, path.join(__dirname, file)]);
    compile('Launcher.cs', launcher);
    const zip = path.join(work, 'payload.zip');
    run(tar, ['-a', '-cf', zip, '-C', payload, 'multivision.exe', 'runtime', 'app']);
    const setup = path.join(work, 'MultiVision-Setup.exe');
    compile('Setup.cs', setup, ['/resource:' + zip + ',payload.zip',
      '/reference:' + path.join(framework, 'System.IO.Compression.dll')]);
    const out = path.join(root, 'dist');
    if (!fs.existsSync(out)) fs.mkdirSync(out);
    if (!fs.lstatSync(out).isDirectory() || fs.lstatSync(out).isSymbolicLink()) throw new Error('dist must be a real directory.');
    const setupHash = createHash('sha256').update(fs.readFileSync(setup)).digest('hex');
    const target = path.join(out, 'MultiVision-Setup-' + pkg.version + '-' + setupHash.slice(0, 10) + '.exe');
    fs.copyFileSync(setup, target, fs.constants.COPYFILE_EXCL);
    const stable = path.join(out, 'MultiVision-Setup.exe');
    if (fs.existsSync(stable)) {
      const entry = fs.lstatSync(stable);
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Refusing to overwrite a redirected setup path.');
      const previous = createHash('sha256').update(fs.readFileSync(stable)).digest('hex');
      const known = fs.readdirSync(out).some(name => name.endsWith('-' + previous.slice(0, 10) + '.exe') &&
        createHash('sha256').update(fs.readFileSync(path.join(out,name))).digest('hex') === previous);
      if (!known) throw new Error('Stable setup is not a known locally built installer; left untouched.');
    }
    const temporary = path.join(out, 'MultiVision-Setup.' + setupHash + '.tmp');
    fs.copyFileSync(target, temporary, fs.constants.COPYFILE_EXCL);
    try { fs.renameSync(temporary, stable); } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    console.log(stable);
    console.log('Build archive: ' + target);
    console.log('Source revision: ' + revision);
    console.log('SHA-256: ' + createHash('sha256').update(fs.readFileSync(target)).digest('hex'));
  } finally {
    // Only the absolute directory freshly allocated by this build is removed.
    if (path.dirname(work) === path.resolve(os.tmpdir()) && path.basename(work).startsWith('multivision-windows-setup-'))
      fs.rmSync(work, { recursive: true, force: true });
  }
}

try { build(); }
catch (error) { console.error(error.stderr || error.message); process.exitCode = 1; }
