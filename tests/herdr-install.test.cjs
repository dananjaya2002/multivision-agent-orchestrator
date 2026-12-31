'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {releaseFromManifest,fetchBytes,installHerdr,extractZip}=require('../src/setup/herdr-install.cjs');
const payload=Buffer.from('synthetic archive');
const hash=createHash('sha256').update(payload).digest('hex');
const version='0.9.5',key='windows-x86_64';
const url='https://github.com/herdrdev/herdr/releases/download/v'+version+'/herdr-windows-x86_64.zip';
const manifest={version,assets:{[key]:url},sha256:{[key]:hash}};
const release=releaseFromManifest(manifest);

test('stable release plan rejects prereleases, untrusted URLs, and missing digests',()=>{
 assert.deepEqual(release,{version,url,sha256:hash});
 assert.throws(()=>releaseFromManifest({...manifest,version:version+'-preview'}),/stable/);
 assert.throws(()=>releaseFromManifest({...manifest,assets:{[key]:url.replace('github.com','invalid.test')}}),/asset/);
 assert.throws(()=>releaseFromManifest({...manifest,sha256:{}}),/checksum/);
});

test('archive download bounds size and follows only known HTTPS asset redirects',async()=>{
 const redirect=location=>new Response(null,{status:302,headers:{location}});
 const options={max:10,redirects:true};
 await assert.rejects(fetchBytes(url,{...options,fetchImpl:async()=>redirect('https://untrusted.test/payload')}),/redirect/);
 await assert.rejects(fetchBytes(url,{...options,fetchImpl:async()=>new Response('12345678901')}),/size/);
 const requests=[];
 const text=await fetchBytes(url,{...options,fetchImpl:async u=>{
  requests.push(u.hostname);
  return requests.length===1?redirect('https://release-assets.githubusercontent.com/test'):new Response('zip');
 }});
 assert.equal(String(text),'zip');
 assert.deepEqual(requests,['github.com','release-assets.githubusercontent.com']);
});

function temp(t){
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-herdr-fixture-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return root;
}

test('verified install preserves archive sidecars and only adds PATH after checking the executable version',async t=>{
 const root=temp(t), env={Path:'existing'}, effects=[];
 const result=await installHerdr(release,{localAppData:root,home:root,env,find:()=>null,
  download:async()=>payload,
  extract:async(zip,stage)=>{
   assert.deepEqual(fs.readFileSync(zip),payload);
   fs.mkdirSync(stage);fs.writeFileSync(path.join(stage,'herdr.exe'),'fake');fs.writeFileSync(path.join(stage,'conpty.dll'),'sidecar');
   effects.push('extract');
  },
  verify:async exe=>{assert.equal(fs.readFileSync(exe,'utf8'),'fake');effects.push('verify');return 'herdr '+version;},
  updatePath:async dest=>{assert.equal(fs.readFileSync(path.join(dest,'conpty.dll'),'utf8'),'sidecar');effects.push('PATH');}
 });
 assert.match(fs.readFileSync(path.join(result.directory,'.multivision-herdr-files'),'utf8'),/ conpty\.dll\n.* herdr\.exe/);
 assert.equal(result.version,version);
 assert.deepEqual(effects,['extract','verify','PATH']);
 assert.equal(env.PATH,result.directory+path.delimiter+'existing');
 assert.equal(Object.keys(env).filter(k=>k.toLowerCase()==='path').length,1);
 assert.deepEqual(fs.readdirSync(path.join(root,'Programs')),['MultiVision Herdr']);
});

test('digest mismatch does not extract or update PATH; existing destination is never overwritten',async t=>{
 const root=temp(t), env={Path:'keep'}, options={localAppData:root,home:root,env,
  find:()=>null,download:async()=>Buffer.from('wrong'),extract:()=>assert.fail(),updatePath:()=>assert.fail()};
 await assert.rejects(installHerdr(release,options),/checksum/);
 const dest=path.join(root,'Programs','MultiVision Herdr');
 fs.mkdirSync(dest);fs.writeFileSync(path.join(dest,'keep'),'owner data');
 await assert.rejects(installHerdr(release,{...options,download:()=>assert.fail()}),/existing/);
 assert.equal(fs.readFileSync(path.join(dest,'keep'),'utf8'),'owner data');
 assert.equal(env.Path,'keep');assert.equal(env.PATH,undefined);
});

test('failed user PATH update rolls back only the new install directory',async t=>{
 const root=temp(t);
 await assert.rejects(installHerdr(release,{localAppData:root,home:root,find:()=>null,
  download:async()=>payload,
  extract:async(_,stage)=>{fs.mkdirSync(stage);fs.writeFileSync(path.join(stage,'herdr.exe'),'fake');},
  verify:async()=> 'herdr '+version,
  updatePath:async()=>{throw Error('simulated PATH failure');}
 }),/simulated PATH failure/);
 assert.deepEqual(fs.readdirSync(path.join(root,'Programs')),[]);
});

test('Windows archive extraction keeps sidecars and rejects traversal before unpacking',{skip:process.platform!=='win32'},async t=>{
 const root=temp(t), zip=path.join(root,'fixture.zip'), stage=path.join(root,'app');
 const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=[
  "$ErrorActionPreference='Stop'",
  'Add-Type -AssemblyName System.IO.Compression',
  'Add-Type -AssemblyName System.IO.Compression.FileSystem',
  '$archive=[IO.Compression.ZipFile]::Open($env:ZIP,[IO.Compression.ZipArchiveMode]::Create)',
  "try { [void]$archive.CreateEntry('herdr.exe'); [void]$archive.CreateEntry('conpty.dll'); if ($env:BAD) {[void]$archive.CreateEntry('../outside')} } finally {$archive.Dispose()}"
 ].join('\n');
 const make=(file,bad)=>execFileSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,ZIP:file,BAD:bad?'1':''}});
 make(zip,false);await extractZip(zip,stage);
 assert.deepEqual(fs.readdirSync(stage).sort(),['conpty.dll','herdr.exe']);
 const invalid=path.join(root,'invalid.zip');
 make(invalid,true);
 await assert.rejects(extractZip(invalid,path.join(root,'rejected')));
 assert.equal(fs.existsSync(path.join(root,'outside')),false);
 assert.equal(fs.existsSync(path.join(root,'rejected')),false);
});
