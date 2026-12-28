'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {runSynthetic}=require('../dashboard/connections/direct-role-test.cjs');
const model='localtrial/qwen3-instruct-4b',good={result:'passed',receiptHash:'a'.repeat(64)};
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mv-diag-spec-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
test('Engineer requires the exact approved change and a valid receipt',async t=>{
 const root=fixture(t);
 const result=await runSynthetic('edit',model,async o=>{
  assert.equal(o.model,model);
  const f=path.join(o.cwd,o.file);
  assert.equal(fs.readFileSync(f,'utf8'),o.beforeMarker+'\n');
  fs.writeFileSync(f,o.afterMarker+'\n');
  return good;
 },root);
 assert.equal(result.result,'passed');
 assert.deepEqual(fs.readdirSync(root),[]);
 assert.equal((await runSynthetic('edit',model,async()=>good,root)).result,'failed');
});
test('QA cannot pass with changed fixture or missing actual evidence',async t=>{
 const root=fixture(t);
 assert.equal((await runSynthetic('test',model,async()=>good,root)).result,'passed');
 assert.equal((await runSynthetic('test',model,async()=>({result:'passed'}),root)).result,'failed');
 const changed=await runSynthetic('test',model,async o=>{
  fs.writeFileSync(path.join(o.cwd,o.file),'modified');
  return good;
 },root);
 assert.equal(changed.result,'failed');
});
test('Unexpected model-created files prevent a pass and are not removed recursively',async t=>{
 const root=fixture(t);let extra;
 const result=await runSynthetic('edit',model,async o=>{
  fs.writeFileSync(path.join(o.cwd,o.file),o.afterMarker+'\n');
  extra=path.join(o.cwd,'extra.txt');fs.writeFileSync(extra,'extra');
  return good;
 },root);
 assert.equal(result.result,'failed');
 assert.ok(fs.existsSync(extra));
});

test('Codex failure reasons are allowlisted and never count as verified evidence',async t=>{
 const root=fixture(t),codex='gpt-6-luna';
 const result=await runSynthetic('codex-edit',codex,async()=>({result:'failed',failureCode:'native_patch_failed'}),root);
 assert.equal(result.result,'failed');
 assert.match(result.reason,/native patch failed/);
 const denied=await runSynthetic('codex-test',codex,async()=>({result:'failed',failureCode:'native_permission_denied'}),root);
 assert.equal(denied.result,'failed');assert.match(denied.reason,/permission or Windows sandbox/);
 const untrusted=await runSynthetic('codex-test',codex,async()=>({result:'failed',failureCode:'untrusted detail'}),root);
 assert.doesNotMatch(untrusted.reason,/untrusted detail/);
 const altered=await runSynthetic('codex-edit',codex,async o=>{
  fs.writeFileSync(path.join(o.cwd,o.file),'unexpected');
  return {result:'failed',failureCode:'native_patch_failed'};
 },root);
 assert.equal(altered.result,'failed');assert.doesNotMatch(altered.reason,/file was not changed/);
});