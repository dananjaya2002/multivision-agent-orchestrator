'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');

test('read-only bindings do not need Git or an ignore rule and retain an owned artifact path',async t=>{
 const temp=fs.realpathSync.native(os.tmpdir());
 const root=fs.mkdtempSync(path.join(temp,'multivision-read-only-'));
 t.after(()=>{
  if(fs.realpathSync.native(root)!==root||path.dirname(root)!==temp||!path.basename(root).startsWith('multivision-read-only-'))throw Error('Refusing fixture cleanup outside the owned directory');
  fs.rmSync(root,{recursive:true,force:true});
 });
 const data=path.join(root,'state');
 fs.mkdirSync(data);
 process.env.HSO_DATA_DIR=data;
 t.after(()=>delete process.env.HSO_DATA_DIR);
 const projects=require('../src/project-identity.cjs'),workspace=require('../src/tasks/task-workspace.cjs');
 const repo=path.join(root,'repo'),folder=path.join(root,'plain');
 fs.mkdirSync(repo);fs.mkdirSync(folder);
 const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
 git('init','-q');
 fs.writeFileSync(path.join(repo,'source.txt'),'owner file');
 fs.writeFileSync(path.join(folder,'notes.txt'),'owner notes');
 const configured={implementation:false,testing:false};
 const gitBefore=git('status','--porcelain=v1','--untracked-files=all');
 let first;
 for(const [dir,id,argScope] of [[repo,'abcdef0123',configured],[folder,'fedcba9876',null]]){
  const project={path:dir,identity:projects.directory(dir)};
  const record=await workspace.bind(project,id,false,undefined,false,argScope);
  const task={...record,id,allowFileEdits:false,mode:'read_only',...(argScope?{taskScope:argScope}:{})};
  assert.equal(record.artifactStorage,'private_read_only');
  assert.equal(record.artifactPath,path.join(projects.directory(data).path,'read-only-artifacts',id));
  assert.ok(projects.equal(workspace.resolve(task,project),record.checkoutIdentity));
  assert.equal(fs.existsSync(path.join(dir,'.multivision-artifacts')),false);
  assert.equal(fs.existsSync(path.join(dir,'.gitignore')),false);
  assert.throws(()=>workspace.resolve({...task,taskScope:{implementation:false,testing:true}},project),/artifact storage/i);
  if(!first)first={task,project};
  else assert.throws(()=>workspace.resolve({...first.task,artifactPath:task.artifactPath},first.project),/artifact path/i);
 }
 assert.equal(git('status','--porcelain=v1','--untracked-files=all'),gitBefore);
 assert.equal(fs.existsSync(path.join(folder,'.git')),false);
 const blocked={path:root,identity:projects.directory(root)};
 await assert.rejects(workspace.bind(blocked,'0123456789',false),/outside the selected checkout/i);
});
