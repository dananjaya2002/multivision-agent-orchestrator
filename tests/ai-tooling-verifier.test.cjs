'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {verifyInventory}=require('../docs/development/verify-ai-tooling.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const marker=name=>'---\nname: '+name+'\ndescription: Synthetic regression fixture.\n---\n';
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-skill-inventory-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const entries=[],agents=path.join(root,'.agents'),skills=path.join(agents,'skills'),manifestPath=path.join(agents,'phase0-skill-manifest.json');
 function put(skill,file,contents,references){
  const full=path.join(skills,skill,...file.split('/'));
  fs.mkdirSync(path.dirname(full),{recursive:true});fs.writeFileSync(full,contents);
  const entry={skill,file,sha256:hash(fs.readFileSync(full)),...(references?{references}:{})};
  const index=entries.findIndex(x=>x.skill===skill&&x.file===file);
  if(index<0)entries.push(entry);else entries[index]=entry;
  return full;
 }
 put('tdd','SKILL.md',marker('tdd'));
 put('tdd','LICENSE','Synthetic license');
 put('tdd','references/notes.md','Synthetic instructions only.');
 put('multivision-development','SKILL.md',marker('multivision-development')+'See [map](../../../docs/CODEBASE-MAP.md) and '+String.fromCharCode(96)+'tdd'+String.fromCharCode(96)+'.\n',['tdd']);
 put('multivision-release','SKILL.md',marker('multivision-release')+'See [map](../../../docs/CODEBASE-MAP.md).\n',[]);
 fs.mkdirSync(path.join(root,'docs'));fs.writeFileSync(path.join(root,'docs','CODEBASE-MAP.md'),'Synthetic map');
 function repin(){fs.writeFileSync(manifestPath,JSON.stringify(entries,null,2)+'\n');return hash(fs.readFileSync(manifestPath));}
 const pin=repin();
 return {root,skills,entries,put,pin,repin,manifestPath};
}
test('verifier accepts the authorized inventories',t=>{
 const f=fixture(t);assert.deepEqual(verifyInventory(f.root,f.pin),{skills:3,files:5,firstParty:2});
});
test('verifier rejects unexpected and missing skill directories',t=>{
 const f=fixture(t);
 fs.mkdirSync(path.join(f.skills,'unauthorized'));
 assert.throws(()=>verifyInventory(f.root,f.pin),/Unexpected or missing project skill entries/);
 fs.rmdirSync(path.join(f.skills,'unauthorized'));
 fs.rmSync(path.join(f.skills,'multivision-release'),{recursive:true});
 assert.throws(()=>verifyInventory(f.root,f.pin),/Unexpected or missing project skill entries/);
});
test('verifier rejects modified vendored content',t=>{
 const f=fixture(t);fs.appendFileSync(path.join(f.skills,'tdd','SKILL.md'),'\nmodified\n');
 assert.throws(()=>verifyInventory(f.root,f.pin),/Content mismatch: tdd\/SKILL.md/);
});
test('verifier rejects invalid first-party metadata and references even with an otherwise valid synthetic digest',t=>{
 const f=fixture(t);
 const bad=marker('wrong')+'See [map](../../../docs/CODEBASE-MAP.md) and '+String.fromCharCode(96)+'tdd'+String.fromCharCode(96)+'.\n';
 f.put('multivision-development','SKILL.md',bad,['tdd']);
 assert.throws(()=>verifyInventory(f.root,f.repin()),/Invalid metadata name/);
 f.put('multivision-development','SKILL.md',marker('multivision-development')+'See [map](../../../docs/missing.md) and '+String.fromCharCode(96)+'tdd'+String.fromCharCode(96)+'.\n',['tdd']);
 assert.throws(()=>verifyInventory(f.root,f.repin()),/Missing reference/);
 f.put('multivision-development','SKILL.md',marker('multivision-development')+'See '+String.fromCharCode(96)+'unknown'+String.fromCharCode(96)+'.\n',['unknown']);
 assert.throws(()=>verifyInventory(f.root,f.repin()),/Unauthorized skill reference/);
});
test('verifier rejects changed manifest, duplicate and unsafe file identities',t=>{
 const f=fixture(t);f.entries.push({...f.entries[0]});
 const changed=f.repin();
 assert.throws(()=>verifyInventory(f.root,f.pin),/Reviewed manifest digest mismatch/);
 assert.throws(()=>verifyInventory(f.root,changed),/Duplicate inventory file/);
 f.entries.pop();f.entries[0].file='../outside.txt';
 assert.throws(()=>verifyInventory(f.root,f.repin()),/Unsafe inventory path/);
});
test('verifier rejects missing license, extra files and directory links',t=>{
 const f=fixture(t),notes=path.join(f.skills,'tdd','references');
 fs.writeFileSync(path.join(notes,'unexpected.txt'),'unexpected');
 assert.throws(()=>verifyInventory(f.root,f.pin),/Unexpected or missing files/);
 fs.unlinkSync(path.join(notes,'unexpected.txt'));
 fs.unlinkSync(path.join(f.skills,'tdd','LICENSE'));f.entries.splice(f.entries.findIndex(x=>x.skill==='tdd'&&x.file==='LICENSE'),1);
 assert.throws(()=>verifyInventory(f.root,f.repin()),/Missing license/);
 f.put('tdd','LICENSE','Synthetic license');
 const approved=f.repin();
 fs.renameSync(notes,path.join(f.root,'other-reference'));
 fs.symlinkSync(path.join(f.root,'other-reference'),notes,process.platform==='win32'?'junction':'dir');
 assert.throws(()=>verifyInventory(f.root,approved),/Unexpected file type/);
});
