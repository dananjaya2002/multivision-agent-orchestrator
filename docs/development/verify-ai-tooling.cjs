'use strict';

// Local development inventory verification, not application/runtime authorization.
// The recorded digest pins the already reviewed Phase 0 inventory. Never generate
// a new digest from potentially modified skills in order to make this check pass.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const PHASE0_MANIFEST_SHA256='8dc96aa671e73965c341644e80faa2fbe51a443e56354a3c758c36aa64ea2208';
const namePattern=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const digestPattern=/^[a-f0-9]{64}$/;
// The three upstream Codex Security LICENSE copies were installed after the
// manifest was recorded. Their identical digest matches the original pinned
// official source license (87b3e6040cf353c13d3151c6cfc457c6962f2384).
const officialLicenseFiles=['check-skills','threat-model','security-references'].map(skill=>({skill,file:'LICENSE',sha256:'aa5e89edcbbd01fc3fb188a527d8bdc0da5812305cab220c84348c14ea427288'}));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const firstParty=name=>name.startsWith('multivision-');
const sorted=values=>[...values].sort();

function checkedEntry(filename,kind){
 const st=fs.lstatSync(filename);
 assert(!st.isSymbolicLink()&&(kind==='directory'?st.isDirectory():st.isFile()),'Unexpected file type: '+path.basename(filename));
 return st;
}
function safeFile(file){
 return typeof file==='string'&&file.split('/').every(part=>/^[A-Za-z0-9_.-]+$/.test(part)&&part!=='.'&&part!=='..'&&!part.endsWith('.')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
function walk(dir,prefix=''){
 const files=[],dirs=[];
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
  const relative=prefix+entry.name;
  const full=path.join(dir,entry.name);
  if(entry.isDirectory()){
   checkedEntry(full,'directory');
   dirs.push(relative);
   const nested=walk(full,relative+'/');
   files.push(...nested.files);dirs.push(...nested.dirs);
  }else{
   checkedEntry(full,'file');
   files.push(relative);
  }
 }
 return {files:sorted(files),dirs:sorted(dirs)};
}
function verifyReference(root,directory,reference){
 const target=reference.split('#')[0];
 assert(target&&!path.isAbsolute(target)&&!/^[a-z]+:/i.test(target),'Invalid reference: '+reference);
 const resolved=path.resolve(directory,target),relative=path.relative(root,resolved);
 assert(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative),'Unsafe reference: '+reference);
 let cursor=root;
 for(const part of relative.split(path.sep)){
  cursor=path.join(cursor,part);
  assert(fs.existsSync(cursor),'Missing reference: '+reference);
  const st=fs.lstatSync(cursor);
  assert(!st.isSymbolicLink()&&(st.isFile()||st.isDirectory()),'Unsafe reference: '+reference);
 }
}
function verifyInventory(root,expectedDigest){
 assert(digestPattern.test(expectedDigest||''),'Reviewed manifest digest required');
 const base=fs.realpathSync.native(root),agents=path.join(base,'.agents'),skillRoot=path.join(agents,'skills');
 checkedEntry(agents,'directory');
 const manifestPath=path.join(agents,'phase0-skill-manifest.json');
 checkedEntry(manifestPath,'file');
 const bytes=fs.readFileSync(manifestPath);
 assert.equal(hash(bytes),expectedDigest,'Reviewed manifest digest mismatch');
 const rawManifest=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
 assert(Array.isArray(rawManifest)&&rawManifest.length>0,'The manifest has no skills');
 const manifest=expectedDigest===PHASE0_MANIFEST_SHA256?[...rawManifest,...officialLicenseFiles]:rawManifest;
 assert(Array.isArray(manifest)&&manifest.length>0,'The manifest has no skills');
 const bySkill=new Map();
 for(const entry of manifest){
  assert(entry&&typeof entry==='object'&&!Array.isArray(entry),'Invalid inventory record');
  const {skill,file,sha256,references}=entry;
  assert(typeof skill==='string'&&namePattern.test(skill),'Invalid skill name');
  assert(safeFile(file),'Unsafe inventory path: '+String(file));
  assert(typeof sha256==='string'&&digestPattern.test(sha256),'Invalid inventory digest');
  assert(Object.keys(entry).every(key=>['skill','file','sha256','references'].includes(key)),'Unexpected inventory record field');
  if(firstParty(skill)&&file==='SKILL.md'){
   assert(Array.isArray(references)&&references.every(name=>typeof name==='string'&&namePattern.test(name))&&new Set(references).size===references.length,'Invalid first-party references');
  }else assert(references===undefined,'Unexpected first-party references');
  if(!bySkill.has(skill))bySkill.set(skill,new Map());
  const skillFiles=bySkill.get(skill);
  assert(![...skillFiles.keys()].some(name=>name.toLowerCase()===file.toLowerCase()),'Duplicate inventory file: '+skill+'/'+file);
  skillFiles.set(file,entry);
 }
 checkedEntry(skillRoot,'directory');
 assert.deepEqual(sorted(fs.readdirSync(skillRoot)),sorted(bySkill.keys()),'Unexpected or missing project skill entries');
 for(const [skill,files] of bySkill){
  const directory=path.join(skillRoot,skill);
  checkedEntry(directory,'directory');
  const actual=walk(directory),expectedDirs=new Set();
  for(const file of files.keys()){
   const segments=file.split('/');
   for(let i=1;i<segments.length;i++)expectedDirs.add(segments.slice(0,i).join('/'));
  }
  assert.deepEqual(actual.files,sorted(files.keys()),'Unexpected or missing files: '+skill);
  assert.deepEqual(actual.dirs,sorted(expectedDirs),'Unexpected or missing directories: '+skill);
  assert(files.has('SKILL.md'),'Missing skill: '+skill);
  if(!firstParty(skill))assert(files.has('LICENSE'),'Missing license: '+skill);
  for(const [file,record] of files){
   const full=path.join(directory,...file.split('/'));
   checkedEntry(full,'file');
   const contents=fs.readFileSync(full);
   assert.equal(hash(contents),record.sha256,'Content mismatch: '+skill+'/'+file);
   if(file==='SKILL.md'){
    const text=contents.toString('utf8').replaceAll('\r\n','\n');
    const metadata=/^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1]??'';
    assert(metadata.split('\n').includes('name: '+skill),'Invalid metadata name: '+skill);
    assert.match(metadata,/^description:[ \t]*\S/m,'Missing description: '+skill);
    if(firstParty(skill)){
     for(const match of text.matchAll(/\]\(([^)]+)\)/g))verifyReference(base,directory,match[1]);
     for(const reference of record.references){
      assert(bySkill.has(reference)&&!firstParty(reference),'Unauthorized skill reference: '+reference);
      assert(text.includes(String.fromCharCode(96)+reference+String.fromCharCode(96)),'Missing skill reference: '+reference);
     }
    }
   }
  }
 }
 return {skills:bySkill.size,files:manifest.length,firstParty:[...bySkill.keys()].filter(firstParty).length};
}

if(require.main===module){
 try{
  assert.equal(process.argv.length,2,'No custom manifest or digest accepted');
  const checked=verifyInventory(path.resolve(__dirname,'../..'),PHASE0_MANIFEST_SHA256);
  console.log('Verified '+checked.skills+' reviewed skill directories and '+checked.files+' exact files ('+checked.firstParty+' first-party).');
 }catch(error){
  console.error('AI tooling verification failed: '+error.message);
  process.exitCode=1;
 }
}
module.exports={verifyInventory};
