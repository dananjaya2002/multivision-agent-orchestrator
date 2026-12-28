'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {versionText,setupId,buildDetails}=require('../src/setup/version.cjs');
const {version}=require('../package.json');

test('CLI displays the product and exposes machine-readable version output',()=>{
 const cli=path.join(__dirname,'..','src','cli.cjs');
 const call=(...args)=>execFileSync(process.execPath,[cli,...args],{encoding:'utf8'}).trim();
 assert.equal(call('--version'),'MultiVision '+version);
 assert.equal(call('-v'),'MultiVision '+version);
 assert.deepEqual(JSON.parse(call('--version','--json')),{name:'MultiVision',version});
 const invalid=require('node:child_process').spawnSync(process.execPath,[cli,'--version','--json','extra'],{encoding:'utf8'});
 assert.equal(invalid.status,1);
 assert.match(invalid.stderr,/Usage: multivision --version/);

 assert.equal(call('init','--help'),call('setup','wizard','--help'));
 assert.match(call('init','--help'),/multivision init/);
});

test('standalone version stays bare and diagnostic metadata validates its receipt',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-setup-id-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const app=path.join(root,'app'),marker=path.join(root,'.multivision-cli-owner');
 fs.mkdirSync(app);
 assert.equal(versionText(app),version);
 const oldDigest=Buffer.alloc(32).toString('base64');
 fs.writeFileSync(marker,oldDigest);assert.equal(versionText(app),version);
 fs.writeFileSync(marker,oldDigest+'\n7293ad9024');
 assert.equal(versionText(app),version);assert.equal(setupId(app),'7293ad9024');
 fs.writeFileSync(marker,oldDigest+'\n7293ad9024\n'+oldDigest);
 assert.equal(versionText(app),version);assert.equal(setupId(app),'7293ad9024');
 const metadata=path.join(app,'release-build.json'),revision='a'.repeat(40);
 fs.writeFileSync(metadata,JSON.stringify({version,revision}));
 assert.deepEqual(buildDetails(app),{version,setupId:'7293ad9024',revision});
 fs.writeFileSync(metadata,JSON.stringify({version:'0.0.0',revision}));
 assert.equal(buildDetails(app).revision,null);
 fs.writeFileSync(marker,oldDigest+'\nscript!bad');assert.equal(setupId(app),null);
});

test('standalone update points to the setup executable without invoking npm',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-update-guidance-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const preload=path.join(root,'preload.cjs');
 fs.writeFileSync(preload,'require('+JSON.stringify(require.resolve('../src/setup/version.cjs'))+').setupId=()=> "735d2d8bd0";\n'+
  'require('+JSON.stringify(require.resolve('../src/setup/npm-update.cjs'))+').update=()=>{throw Error("unexpected npm updater");};');
 const cli=path.join(__dirname,'..','src','cli.cjs');
 assert.match(execFileSync(process.execPath,['--require',preload,cli,'update'],{encoding:'utf8'}),
  /MultiVision-Setup\.exe with the update argument/);
 const result=require('node:child_process').spawnSync(process.execPath,
  ['--require',preload,cli,'update','candidate.tgz','--sha256','a'.repeat(64)],{encoding:'utf8'});
 assert.equal(result.status,1);
 assert.match(result.stderr,/Standalone installs require MultiVision-Setup\.exe update/);
});
