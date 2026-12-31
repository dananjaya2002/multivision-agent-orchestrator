'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {findExecutable}=require('../src/setup/preflight.cjs');
const discovery=require('../src/executable-discovery.cjs');
test('preflight retains the original callable lookup interface',()=>assert.equal(findExecutable,discovery.findExecutable));
const {codexExecutable}=require('../src/runtimes/codex-cli.cjs');

function fixture(t){
 const base=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(base,'mv executable lookup '));
 t.after(()=>{if(path.dirname(root)===base&&fs.realpathSync.native(root)===root)fs.rmSync(root,{recursive:true,force:true});});
 return root;
}

test('lookup preserves directory precedence, ordered names, spaces and Windows Path fallback',t=>{
 const root=fixture(t),first=path.join(root,'first folder'),second=path.join(root,'second folder');
 fs.mkdirSync(first);fs.mkdirSync(second);
 const names=['preferred.exe','alternate.cmd'];
 const early=path.join(first,names[1]),late=path.join(second,names[0]);
 fs.writeFileSync(early,'fixture');fs.writeFileSync(late,'fixture');
 const value=[path.join(root,'missing'),'',first,second].join(path.delimiter);
 assert.equal(findExecutable(names,{PATH:value}),early,'first PATH directory wins even over a preferred name later');
 assert.equal(findExecutable(names,{Path:value}),early);
 assert.equal(findExecutable(names,{PATH:second,Path:first}),late);
 assert.equal(findExecutable(names,{PATH:'',Path:value}),early);
 const preferred=path.join(first,names[0]);
 fs.mkdirSync(preferred);
 assert.equal(findExecutable(names,{PATH:value}),early,'directory is not an executable file');
 fs.rmdirSync(preferred);fs.writeFileSync(preferred,'fixture');
 assert.equal(findExecutable(names,{PATH:value}),preferred,'name order applies within one directory');
 assert.equal(findExecutable(['absent.exe'],{PATH:value}),null);
 assert.equal(findExecutable(names,{}),null);
});

test('Codex Windows npm shim resolves only an existing fixed native executable layout', {skip:process.platform!=='win32'||!['x64','arm64'].includes(process.arch)}, t=>{
 const root=fixture(t),shim=path.join(root,'codex.cmd');
 fs.writeFileSync(shim,'untrusted shim text must not be executed');
 const prior=process.env.PATH;
 process.env.PATH=root;
 try{
  assert.equal(codexExecutable(),null);
  const arch=process.arch,triple=arch==='x64'?'x86_64-pc-windows-msvc':'aarch64-pc-windows-msvc';
  const native=path.join(root,'node_modules','@openai','codex','node_modules','@openai','codex-win32-'+arch,'vendor',triple,'bin','codex.exe');
  fs.mkdirSync(path.dirname(native),{recursive:true});fs.writeFileSync(native,'fixture');
  assert.equal(codexExecutable(),native);
  const direct=path.join(root,'codex.exe');fs.writeFileSync(direct,'fixture');
  assert.equal(codexExecutable(),direct);
 }finally{if(prior===undefined)delete process.env.PATH;else process.env.PATH=prior;}
});

test('managed OpenCode fallback does not accept a redirected installation directory',t=>{
 const root=fixture(t),appData=path.join(root,'private-appdata');
 const programs=path.join(appData,'Programs'),outside=path.join(root,'other-install');
 const expected=path.join(programs,'OpenCode-v2.5.0');
 fs.mkdirSync(programs,{recursive:true});
 fs.mkdirSync(path.join(outside,'bin'),{recursive:true});
 fs.writeFileSync(path.join(outside,'bin','opencode.exe'),'fixture');
 fs.symlinkSync(outside,expected,process.platform==='win32'?'junction':'dir');
 try{
  const {findOpenCode}=require('../src/runtimes/opencode-executable.cjs');
  assert.equal(findOpenCode({platform:'win32',find:()=>null,localAppData:appData}),null);
 }finally{fs.unlinkSync(expected);}
});

test('native executable lookup skips relative PATH entries without changing the generic lookup contract',t=>{
 const root=fixture(t),early=path.join(root,'relative'),late=path.join(root,'absolute');
 fs.mkdirSync(early);fs.mkdirSync(late);
 const candidate=path.join(early,'codex.exe'),expected=path.join(late,'codex.exe');
 fs.writeFileSync(candidate,'fixture',{mode:0o755});fs.writeFileSync(expected,'fixture',{mode:0o755});
 if(process.platform!=='win32'){fs.chmodSync(candidate,0o755);fs.chmodSync(expected,0o755);}
 const relative=path.relative(process.cwd(),early);
 assert.equal(path.isAbsolute(relative),false);
 const env={PATH:[relative,late].join(path.delimiter)};
 assert.equal(findExecutable(['codex.exe'],env),path.join(relative,'codex.exe'));
 assert.equal(discovery.findNativeExecutable(['codex.exe'],env),expected);
 assert.equal(discovery.findNativeExecutable(['codex.exe'],{PATH:relative}),null);
 assert.equal(discovery.findNativeExecutable(['../codex.exe'],env),null);
});
test('Unix native lookup ignores non-executable shadows instead of masking the real CLI',{skip:process.platform==='win32'},t=>{
 const root=fixture(t),early=path.join(root,'early'),late=path.join(root,'late');
 fs.mkdirSync(early);fs.mkdirSync(late);
 const shadow=path.join(early,'codex'),real=path.join(late,'codex');
 fs.writeFileSync(shadow,'fixture');fs.chmodSync(shadow,0o644);fs.writeFileSync(real,'fixture');fs.chmodSync(real,0o755);
 assert.equal(findExecutable(['codex'],{PATH:[early,late].join(path.delimiter)}),shadow);
 assert.equal(discovery.findNativeExecutable(['codex'],{PATH:[early,late].join(path.delimiter)}),real);
});
test('Codex executable selection is centralized, keeps platform name order and rejects relative native paths before launch',t=>{
 const native=require('../src/runtimes/codex-executable.cjs');
 assert.equal(native.codexExecutable,codexExecutable);
 assert.equal(require('../src/runtimes/codex.cjs').executableNames,native.executableNames);
 const root=fixture(t),candidate=path.join(root,'codex.exe'),calls=[];
 fs.writeFileSync(candidate,'fixture');
 assert.equal(native.codexExecutable({platform:'win32',arch:'x64',find:names=>{calls.push(names);return candidate;}}),candidate);
 assert.deepEqual(calls,[['codex.exe','codex.cmd']]);
 assert.equal(native.codexExecutable({platform:'win32',arch:'x64',find:()=>path.relative(process.cwd(),candidate)}),null);
 assert.equal(native.codexExecutable({platform:'linux',find:names=>{assert.deepEqual(names,['codex']);return candidate;}}),candidate);
 assert.equal(native.codexExecutable({platform:'linux',find:()=>null}),null);
});
test('simulated Windows x64 and ARM64 resolve only their exact known native Codex shim layouts',t=>{
 const {codexExecutable}=require('../src/runtimes/codex-executable.cjs'),root=fixture(t),shim=path.join(root,'codex.cmd');
 fs.writeFileSync(shim,'synthetic shim is never executed');
 for(const [arch,triple] of [['x64','x86_64-pc-windows-msvc'],['arm64','aarch64-pc-windows-msvc']]){
  const binary=path.join(root,'node_modules','@openai','codex-win32-'+arch,'vendor',triple,'bin','codex.exe');
  fs.mkdirSync(path.dirname(binary),{recursive:true});fs.writeFileSync(binary,'synthetic native file');
  assert.equal(codexExecutable({platform:'win32',arch,find:()=>shim}),binary);
 }
 for(const arch of ['ia32','constructor','__proto__',null])assert.equal(codexExecutable({platform:'win32',arch,find:()=>shim}),null);
});