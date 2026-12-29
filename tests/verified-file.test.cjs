'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createVerifier,readVerified}=require('../src/verified-file.cjs');
const ino=23080948092456776n, volume=3864104718n;
const stat=(patch={})=>({dev:0n,ino,nlink:1n,size:22n,ctimeNs:1798528174532473400n,mtimeNs:1798528174532473400n,isFile:()=>true,isSymbolicLink:()=>false,...patch});
function fixture({platform='win32',before=stat(),first=stat({dev:volume}),second=first,pathAfter=before,handleAfter=first,redirect=false,short=false}={}){
 const file=path.resolve('sample.txt'),opened=[],closed=[];let count=0,paths=0,handles=0;
 const lstatSync=()=>paths++===0?before:pathAfter;
 const realpathSync={native:()=>redirect?path.resolve('different.txt'):file};
 const fake={constants:fs.constants,lstatSync,realpathSync,openSync:()=>{opened.push(++count);return count;},closeSync:fd=>closed.push(fd),fstatSync:fd=>fd===2?second:(handles++===0?first:handleAfter),readSync:(fd,buffer)=>{Buffer.from('Feature status: ready\n').copy(buffer);return short?21:22;}};
 return {file,opened,closed,reader:createVerifier(fake,path,platform)};
}
test('Windows path stat dev=0 and verified real-volume handles agree on exact 64-bit file ID',()=>{
 const t=fixture(),r=t.reader.readVerified(t.file,{maxBytes:22});assert.equal(r.pathStat.ino,ino);assert.equal(r.handleStat.dev,volume);assert.equal(r.bytes.toString(),'Feature status: ready\n');assert.deepEqual(t.opened,[1,2]);assert.deepEqual(t.closed.sort(),[1,2]);
});
test('strict same-volume filesystem reads do not need a second handle',()=>{
 const s=stat({dev:volume}),t=fixture({platform:'linux',before:s,first:s,pathAfter:s});assert.equal(t.reader.readVerified(t.file).bytes.length,22);assert.deepEqual(t.opened,[1]);assert.deepEqual(t.closed,[1]);
});
test('unknown path volume exception is Windows-only and never accepts different nonzero volumes',()=>{
 for(const t of [fixture({platform:'linux'}),fixture({before:stat({dev:9n})}),fixture({first:stat({dev:0n,ino:ino+1n})}),fixture({first:stat({dev:0n})})]){assert.throws(()=>t.reader.readVerified(t.file),/identity/);assert.deepEqual(t.opened,t.closed.sort());}
});
test('mismatched inode, size, links, file type, timestamp or independent handle fail closed',()=>{
 for(const options of [{first:stat({dev:volume,ino:ino+1n})},{first:stat({dev:volume,nlink:2n})},{first:stat({dev:volume,size:21n})},{first:stat({dev:volume,ctimeNs:0n})},{first:stat({dev:volume,mtimeNs:0n})},{first:stat({dev:volume,isFile:()=>false})},{second:stat({dev:volume+1n})},{second:stat({dev:volume,ino:ino+1n})},{pathAfter:stat({ino:ino+1n})},{handleAfter:stat({dev:volume,mtimeNs:0n})},{redirect:true},{short:true}]){
  const t=fixture(options);assert.throws(()=>t.reader.readVerified(t.file),/identity/);assert.deepEqual(t.opened,t.closed.sort());
 }
});
test('real immutable file read and hard link refusal',t=>{
 const root=fs.realpathSync.native(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'mv-verified-file-')),file=path.join(dir,'probe.txt'),link=path.join(dir,'link.txt');
 t.after(()=>{for(const p of [link,file])if(fs.existsSync(p))fs.unlinkSync(p);fs.rmdirSync(dir);});
 fs.writeFileSync(file,'Feature status: ready\n');assert.equal(readVerified(file,{maxBytes:22}).bytes.length,22);assert.throws(()=>readVerified(file,{maxBytes:21}),/identity/);
 fs.linkSync(file,link);assert.throws(()=>readVerified(file),/identity/);
});

test('append-only reader retains a stable prefix on Windows with independently verified handle volume',()=>{
 const t=fixture();assert.equal(t.reader.readVerifiedPrefix(t.file,{maxBytes:22}).toString(),'Feature status: ready\n');assert.deepEqual(t.opened,[1,2]);
 const invalid=fixture({second:stat({dev:volume+1n})});assert.throws(()=>invalid.reader.readVerifiedPrefix(invalid.file),/identity/);
 const truncated=fixture({handleAfter:stat({dev:volume,size:21n})});assert.throws(()=>truncated.reader.readVerifiedPrefix(truncated.file),/identity/);
});

test('append-only reader permits real growth without accepting rewritten prefix',t=>{
 const root=fs.realpathSync.native(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'mv-verified-prefix-')),file=path.join(dir,'transcript.jsonl');
 t.after(()=>{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(dir);});
 let calls=0;const layer={...fs,readSync(fd,bytes,...args){const n=fs.readSync(fd,bytes,...args);if(calls++===0)fs.appendFileSync(file,'next\n');return n;}};
 fs.writeFileSync(file,'first\n');assert.equal(createVerifier(layer,path,process.platform).readVerifiedPrefix(file).toString(),'first\n');
 calls=0;const changed={...layer,readSync(fd,bytes,...args){const n=fs.readSync(fd,bytes,...args);if(calls++===0)fs.writeFileSync(file,'other\nnext\n');return n;}};
 fs.writeFileSync(file,'first\n');assert.throws(()=>createVerifier(changed,path,process.platform).readVerifiedPrefix(file),/identity/);
});

test('new project bindings use a stable volume and never accept a historical unknown device', {skip:process.platform!=='win32'},t=>{
 const projects=require('../src/project-identity.cjs'),base=fs.realpathSync.native(os.tmpdir()),dir=fs.mkdtempSync(path.join(base,'mv-project-volume-'));
 t.after(()=>fs.rmdirSync(dir));
 const current=projects.directory(dir),stat=fs.statSync,lstat=fs.lstatSync;
 const mock=(method,original)=>t.mock.method(fs,method,(file,opts)=>{const info=original(file,opts);if(file===dir&&opts?.bigint===true)info.dev=0n;return info;});
 const s=mock('statSync',stat),l=mock('lstatSync',lstat),legacyRuntime=projects.directory(dir);s.mock.restore();l.mock.restore();
 assert.equal(projects.equal(legacyRuntime,current),true);assert.notEqual(current.device,'0');
 assert.equal(projects.equal({...current,device:'0'},current),false);
});
