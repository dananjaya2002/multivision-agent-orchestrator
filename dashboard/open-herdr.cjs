'use strict';
const fs = require('node:fs');
const path = require('node:path').win32;
const { spawn } = require('node:child_process');
const { runCommand } = require('../src/process-command.cjs');
const {pathValue,normalizePathEnv}=require('../src/windows-path-environment.cjs');

const localPath = value => typeof value === 'string' && value.length <= 1024 &&
  /^[a-z]:[\\/]/i.test(value) && !/[\x00-\x1f";]/.test(value);
const samePath = (a, b) => localPath(a) && localPath(b) && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();

function findHerdr(env, exists) {
  const bin = env.HSO_HERDR_BIN || 'herdr';
  const candidates = localPath(bin) ? [bin] :
    /^herdr(?:\.exe)?$/i.test(bin) ? pathValue(env,'win32').split(';')
      .map(dir => dir.replace(/^"(.*)"$/, '$1')).filter(localPath).map(dir => path.join(dir, 'herdr.exe')) : [];
  return candidates.find(file => /\.exe$/i.test(file) && exists(file));
}

async function prepare({ env = process.env, platform = process.platform, run = runCommand,
  nodePath = process.execPath, helperPath = __filename,
  exists = (file, appAlias) => {
    try {
      const info = (appAlias ? fs.lstatSync : fs.statSync)(file);
      return info.isFile() || (appAlias && info.isSymbolicLink());
    } catch { return false; }
  } } = {}) {
  if (platform !== 'win32') throw new Error('Open your Herdr session from a local terminal on this computer.');
  env=normalizePathEnv(env,platform);
  const terminal = localPath(env.LOCALAPPDATA) && path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe');
  if (!terminal || !exists(terminal, true)) throw new Error('Windows Terminal was not found. Open your existing Herdr terminal instead.');
  const herdr = findHerdr(env, exists);
  if (!herdr) throw new Error('Herdr was not found. Open your existing Herdr terminal instead.');
  const safeFailure = reason => Object.assign(new Error('This dashboard cannot reach its Herdr server. '+reason),{herdrProbe:true});
  const probe = async environment => {
    let value;
    try { value = JSON.parse(await run(herdr, ['status', 'server', '--json'], { env: environment, timeoutMs: 2500 })); }
    catch (error) {
      if (/access is denied|permission denied|PermissionDenied|EACCES/i.test(error.message))
        throw safeFailure('Windows denied access. Open Herdr from its existing terminal.');
      if (/timed? ?out|timeout/i.test(error.message))
        throw safeFailure('The status check timed out. Try again or use the existing terminal.');
      throw safeFailure('The status check failed. Use the existing Herdr terminal.');
    }
    if (value?.running===false) throw safeFailure('The server is stopped. Use Start Herdr server in Settings.');
    if (!localPath(value?.socket) || !/\.sock$/i.test(value.socket) || value.running !== true)
      throw safeFailure('The server identity could not be verified.');
    if (value.compatible !== true || value.endpoint_compatible !== true || value.restart_needed === true)
      throw safeFailure('The running server is incompatible or needs a restart. Check it in the existing terminal.');
    return value.socket;
  };
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(?:HSO_|HERDR_(?:CLIENT_SOCKET_PATH|ENV|PANE_ID|TAB_ID|WORKSPACE_ID)$)/i.test(key)));
  try {
    const socket = await probe(env);
    if (env.HERDR_SOCKET_PATH && !samePath(env.HERDR_SOCKET_PATH, socket)) throw safeFailure('The dashboard and Herdr reported different sessions.');
    childEnv.HERDR_SOCKET_PATH = socket;
    if (!samePath(await probe(childEnv), socket)) throw safeFailure('The Herdr session changed while checking. Try again.');
  } catch (error) {
    if(error.herdrProbe) throw error;
    throw safeFailure('Use its existing terminal and try again.');
  }
  // Herdr 0.9.5's client-only mode never starts or replaces a server. It uses the
  // client socket paired with HERDR_SOCKET_PATH. Do not fall back to plain herdr.
  const version = await run(herdr, ['--version'], { env, timeoutMs: 2500 }).catch(() => '');
  if (!/^herdr 0\.9\.5$/.test(version.trim()))
    throw new Error('This Herdr version has not been verified for one-click attach. Open its existing terminal instead.');
  if (!localPath(nodePath) || !localPath(helperPath))
    throw new Error('The dashboard must run from a local Windows path to open Herdr.');
  // The helper receives the verified socket explicitly. Windows Terminal can
  // rebuild a tab's environment; losing the inherited pin must not open a
  // different (for example, the default) Herdr session.
  return { terminal, args: ['--window', 'new', 'new-tab', nodePath, helperPath, herdr, childEnv.HERDR_SOCKET_PATH], env: childEnv,
    session:{binary:herdr,socket:childEnv.HERDR_SOCKET_PATH,node:nodePath,helper:helperPath} };
}

function launch(plan, start = spawn) {
  return new Promise((resolve, reject) => {
    const child = start(plan.terminal, plan.args, { env: normalizePathEnv(plan.env,'win32'), shell: false, stdio: 'ignore', windowsHide: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

function attach(herdr, socket, {env=process.env, start=spawn}={}) {
  if (!localPath(herdr) || !/\.exe$/i.test(herdr) || !localPath(socket) || !/\.sock$/i.test(socket))
    throw new Error('Invalid existing Herdr session.');
  const attachEnv = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(?:HSO_|HERDR_(?:SOCKET_PATH|CLIENT_SOCKET_PATH|SESSION|ENV|PANE_ID|TAB_ID|WORKSPACE_ID)$)/i.test(key)));
  attachEnv.HERDR_SOCKET_PATH = socket;
  return start(herdr, ['client'], {stdio:'inherit',shell:false,env:normalizePathEnv(attachEnv,'win32')});
}

if (require.main === module) {
  try {
    const child = attach(...process.argv.slice(2));
    child.once('error', () => { console.error('Could not open the existing Herdr session.'); process.exitCode = 1; });
    child.once('exit', code => { process.exitCode = code ?? 1; });
  } catch {
    console.error('No verified Herdr session to attach to.');
    process.exitCode = 1;
  }
}
let lastLaunch=null;
async function open(plan,{focus=require('./focus-herdr-window.cjs').focusWindowsTerminal,start=launch,now=Date.now,pause=require('node:timers/promises').setTimeout,allowPinnedNewClient=false}={}) {
  let result=await focus(plan);
  // Process discovery can briefly fail to identify a newly attached client.
  // Retry verification once, never launch if a previously observed client disappears.
  if(!allowPinnedNewClient&&result==='unverified'){
    await pause(300);
    result=await focus(plan);
    if(result==='none')return 'unverified';
  }
  if(result==='focused')return 'focused';
  // An explicit named-session View may request a new client pinned to the
  // independently verified socket. Never guess which existing tab is correct.
  if(!allowPinnedNewClient){
    if(['ambiguous','unverified'].includes(result))return result;
    if(result!=='none')return 'switch';
  }else if(!['none','ambiguous','unverified','switch'].includes(result))return 'switch';
  // A newly launched client may not yet be visible to process discovery.
  if(lastLaunch&&samePath(lastLaunch.socket,plan.session.socket)&&now()-lastLaunch.time<5000)return 'opening';
  await start(plan);
  lastLaunch={socket:plan.session.socket,time:now()};
  // A newly opened pinned client may now be focusable. Never claim window
  // activation until the existing nonce + UIA foreground check confirms it.
  await pause(300);
  return await focus(plan)==='focused'?'focused':'opening';
}
module.exports = { prepare, launch, open, attach, findHerdr };
