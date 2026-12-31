'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const projects=require('../src/project-identity.cjs');

test('real directory identity is stable, absolute and bound to the same directory, not its reusable name',t=>{
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-directory-identity-'));
 const target=path.join(root,'approved'),old=path.join(root,'old'),file=path.join(root,'file.txt');
 t.after(()=>{if(fs.existsSync(file))fs.unlinkSync(file);for(const dir of [target,old,root])if(fs.existsSync(dir))fs.rmdirSync(dir);});
 fs.mkdirSync(target);fs.writeFileSync(file,'synthetic');
 const identity=projects.directory(target);
 assert.deepEqual(Object.keys(identity),['schema','path','device','inode']);
 assert.equal(identity.schema,1);
 assert.equal(identity.path,fs.realpathSync.native(target));
 assert.match(identity.device,/^\d+$/);assert.match(identity.inode,/^[1-9]\d*$/);
 assert.deepEqual(projects.directory(path.join(target,'.')),identity);
 assert.equal(projects.assertDirectory(identity,target),undefined);
 assert.throws(()=>projects.assertDirectory({...identity,device:'0'},target),{name:'Error',message:'Project directory identity differs from authorized checkout'});
 for(const invalid of [null,'relative/file'])assert.throws(()=>projects.directory(invalid),/Project directory must be absolute/);
 for(const invalid of [file,path.join(root,'missing')])assert.throws(()=>projects.directory(invalid),/Project directory identity unavailable; inspect the configured directory/);
 fs.renameSync(target,old);fs.mkdirSync(target);
 const replacement=projects.directory(target);
 assert.equal(replacement.path,identity.path);
 assert.notEqual(replacement.inode,identity.inode);
 assert.throws(()=>projects.assertDirectory(identity,target),projects.IdentityMismatch);
 assert.equal(projects.assertDirectory(replacement,target),undefined);
});

test('directory evidence can be captured without loading project and task authorization',()=>{
 const script=`
 const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const d=require('./src/project-directory.cjs');
 const root=fs.realpathSync.native(os.tmpdir());
 const identity=d.directory(root);
 assert.equal(d.assertDirectory(identity,root),undefined);
 assert.deepEqual(Object.keys(d).sort(),['IdentityMismatch','assertDirectory','directory','equal','samePath']);
 for(const name of ['./src/common.cjs','./src/project-identity.cjs','./src/tasks/task-workspace.cjs','./src/manager.cjs','./src/runner.cjs','./src/runtimes/agent-adapters.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Directory evidence loaded '+name);
 const legacy=require('./src/project-identity.cjs');
 for(const name of Object.keys(d))assert.equal(legacy[name],d[name]);
 assert.throws(()=>d.assertDirectory({...identity,inode:'0'},root),legacy.IdentityMismatch);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
