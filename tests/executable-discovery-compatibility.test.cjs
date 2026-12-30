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
