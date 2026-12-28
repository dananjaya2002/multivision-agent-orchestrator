'use strict';
const { strict: assert } = require('node:assert');
const { EventEmitter, once } = require('node:events');
const { createServer } = require('node:http');
const { PassThrough, Writable } = require('node:stream');
const test = require('node:test');
const { confirmDashboardShutdown } = require('../src/setup/dashboard-shutdown.cjs');

function terminal({ raw = false } = {}) {
 const input = new PassThrough();
 input.isTTY = true;
 input.isRaw = raw;
 const modes = [];
 input.setRawMode = value => { modes.push(value); input.isRaw = value; };
 let text = '';
 const output = new Writable({ write(chunk, encoding, done) { text += chunk.toString(); done(); } });
 output.isTTY = true;
 const lifecycle = new EventEmitter();
 return { input, output, lifecycle, modes, text: () => text };
}

test('Ctrl+C then N, Enter or Esc keeps the same HTTP dashboard reachable; Y closes it', async t => {
 const terminalState = terminal();
 const { input, modes, lifecycle, text } = terminalState;
 const server = createServer((request, response) => response.end('same dashboard'));
 server.listen(0, '127.0.0.1');
 await once(server, 'listening');
 t.after(() => { if (server.listening) server.close(); });
 const url = 'http://127.0.0.1:' + server.address().port;
 confirmDashboardShutdown(server, terminalState);
 assert.deepEqual(modes, [true]);
 input.write('y'); // A stray Y outside a confirmation is ignored.
 for (const key of ['n', '\r', '\x1b']) {
  input.write('\x03');
  assert.match(text(), /Stop the dashboard\? \[y\/N\]/);
  input.write(key);
  if (key === '\x1b') {
   // Bare Escape is distinguished from a longer ANSI escape sequence.
   await new Promise(resolve => setTimeout(resolve, 550));
  }
  assert.match(text(), /Dashboard stays running/);
  const result = await fetch(url);
  assert.equal(await result.text(), 'same dashboard');
 }
 const closed = once(server, 'close');
 input.write('\x03');
 input.write('?');
 assert.equal(server.listening, true);
 input.write('Y');
 await closed;
 assert.match(text(), /Stopping dashboard/);
 assert.deepEqual(modes, [true, false]);
 assert.equal(input.listenerCount('keypress'), 0);
 assert.equal(lifecycle.listenerCount('exit'), 0);
 assert.equal(input.isPaused(), true);
 await assert.rejects(fetch(url));
});

test('does not change a noninteractive stream or one without raw-mode support', () => {
 const input = new PassThrough();
 const server = new EventEmitter();
 const { output, lifecycle } = terminal();
 assert.equal(confirmDashboardShutdown(server, { input, output, lifecycle }), false);
 input.isTTY = true;
 assert.equal(confirmDashboardShutdown(server, { input, output, lifecycle }), false);
 assert.equal(input.listenerCount('keypress'), 0);
 assert.equal(server.listenerCount('close'), 0);
});

test('keeps an already raw terminal raw and removes the listening loop on exit', () => {
 const terminalState = terminal({ raw: true }), server = new EventEmitter();
 const { input, lifecycle, modes } = terminalState;
 confirmDashboardShutdown(server, terminalState);
 lifecycle.emit('exit');
 assert.equal(input.isRaw, true);
 assert.equal(input.listenerCount('keypress'), 0);
 assert.equal(server.listenerCount('close'), 0);
 assert.deepEqual(modes, []);
});

test('closing without a console handle still detaches listeners and pauses input', () => {
 const terminalState = terminal(), server = new EventEmitter();
 const { input, lifecycle } = terminalState;
 const enableRawMode = input.setRawMode;
 input.setRawMode = value => {
  if (!value) throw new Error('Console detached');
  enableRawMode(value);
 };
 confirmDashboardShutdown(server, terminalState);
 assert.doesNotThrow(() => server.emit('close'));
 assert.equal(input.listenerCount('keypress'), 0);
 assert.equal(lifecycle.listenerCount('exit'), 0);
 assert.equal(input.isPaused(), true);
});

test('bare launcher closes dashboard with default keep and explicit stop choices', async () => {
 for(const [key,expected] of [['\r',false],['y',false],['n',true],['\x1b',false]]){
  const term=terminal(), server=new EventEmitter(), choices=[];
  server.close=()=>server.emit('close');
  const closed=once(server,'close');
  confirmDashboardShutdown(server,{...term,
   chooseHerdr:async stop=>{choices.push(stop);return 'handoff choice';}});
  term.input.write('\x03');
  assert.match(term.text(),/Do you want to continue the Herdr session\? \[Y\/n\]/);
  term.input.write('\x03');
  assert.equal(term.text().match(/Do you want to continue the Herdr session/g).length,1);
  term.input.write(key);
  await closed;
  assert.deepEqual(choices,[expected]);
  assert.deepEqual(term.modes,[true,false]);
 }
});

test('bare CLI uses the Herdr choice through the real launcher without stopping any actual services',t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mv-shutdown-fixture-'));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const cli=require.resolve('../src/cli.cjs'),preload=path.join(tmp,'preload.cjs');
 fs.writeFileSync(preload,[
  "const tty=process.env.MV_TTY==='1';",
  // This fixture tests shutdown after setup, not first-time initialization.
  "require("+JSON.stringify(require.resolve('../src/common.cjs'))+").config=()=>({projects:[],useModelOverrides:true});",
  "Object.defineProperty(process.stdin,'isTTY',{value:tty}); Object.defineProperty(process.stdout,'isTTY',{value:tty}); process.stdin.setRawMode=()=>{};",
  "require("+JSON.stringify(require.resolve('../src/setup/dashboard-owner.cjs'))+").prepareOwnerDashboard=async()=>({ownerMode:'unbound'});",
  "require("+JSON.stringify(require.resolve('../src/setup/herdr-lifecycle.cjs'))+").createHerdrLifecycle=()=>({available:true,start:async()=>({action:'started'}),stopOwnedIdle:async()=>{console.log('FIXTURE STOP REQUEST');return {action:'stopped'};},close:()=>{}});",
  "require("+JSON.stringify(require.resolve('../dashboard/server.cjs'))+").startDashboard=()=>{const {EventEmitter}=require('node:events'),server=new EventEmitter();server.close=()=>server.emit('close');setImmediate(()=>{server.emit('listening');if(!tty)server.close();});return server;};"
 ].join('\n'));
 for(const [input,stop] of [['\x03\x03\r',false],['\x03Y',false],['\x03n',true]]){
  const result=spawnSync(process.execPath,['-r',preload,cli],{input,encoding:'utf8',timeout:5000,env:{...process.env,MV_TTY:'1',HSO_DATA_DIR:path.join(tmp,'data')}});
  assert.equal(result.status,0,result.stderr);
  assert.equal((result.stdout.match(/Do you want to continue the Herdr session/g)||[]).length,1,result.stdout);
  assert.equal(result.stdout.includes('FIXTURE STOP REQUEST'),stop,result.stdout);
  assert.match(result.stdout,stop?/Herdr stopped/:/keeping Herdr running/);
 }
 const nonTTY=spawnSync(process.execPath,['-r',preload,cli],{input:'',encoding:'utf8',timeout:5000,env:{...process.env,MV_TTY:'0',HSO_DATA_DIR:path.join(tmp,'data')}});
 assert.equal(nonTTY.status,0,nonTTY.stderr);
 assert.doesNotMatch(nonTTY.stdout,/continue the Herdr session|FIXTURE STOP REQUEST/);
});
