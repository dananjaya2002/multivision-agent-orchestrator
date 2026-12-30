'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {test}=require('node:test');
const {spawnSync}=require('node:child_process');

test('configuration readiness distinguishes the omitted builtin file from invalid or explicit configuration',()=>{
 const {configOrUninitialized,nextStep}=require('../src/setup/first-run.cjs');
 const previous=process.env.HSO_CONFIG;
 try{
  delete process.env.HSO_CONFIG;
  const root=path.resolve(__dirname,'synthetic-root');
  const builtin=path.join(root,'organization.json');
  const config={projects:[]};
  const error=Object.assign(new Error('fixture absent'),{code:'ENOENT',path:builtin});
  const c={ROOT:root,CONFIG_PATH:builtin,config:()=>config};
  assert.equal(configOrUninitialized(c),config);
  assert.equal(nextStep,'Run multivision project init <project-key> from any terminal, then enter the full project folder path.');
  c.config=()=>{throw error;};
  assert.equal(configOrUninitialized(c),null);
  process.env.HSO_CONFIG=builtin;
  assert.throws(()=>configOrUninitialized(c),e=>e===error);
  delete process.env.HSO_CONFIG;
  for(const [code,actual,configured] of [
   ['ENOENT',path.join(root,'elsewhere.json'),builtin],
   ['ENOENT',path.join(root,'elsewhere.json'),path.join(root,'elsewhere.json')],
   ['EACCES',builtin,builtin],
   ['EINVAL',builtin,builtin],
   [undefined,undefined,builtin]
  ]){
   const failure=Object.assign(new Error('fixture config error'),{code,path:actual});
   c.CONFIG_PATH=configured;c.config=()=>{throw failure;};
   assert.throws(()=>configOrUninitialized(c),e=>e===failure);
  }
 }finally{
  if(previous===undefined)delete process.env.HSO_CONFIG;
  else process.env.HSO_CONFIG=previous;
 }
});

test('configuration readiness can be evaluated without loading interactive setup or orchestration',()=>{
 const result=spawnSync(process.execPath,['-e',`
  const assert=require('node:assert/strict');
  const readiness=require('./src/setup/config-readiness.cjs');
  const value={projects:[]};
  assert.equal(readiness.configOrUninitialized({config:()=>value}),value);
  for(const module of ['./src/common.cjs','./src/setup/first-run.cjs',
    './src/setup/dashboard-owner.cjs','./src/setup/setup-lifecycle.cjs','./src/setup/guided-wizard.cjs'])
   assert.equal(Boolean(require.cache[require.resolve(module)]),false,'Readiness loaded '+module);
  const legacy=require('./src/setup/first-run.cjs');
  assert.equal(legacy.configOrUninitialized,readiness.configOrUninitialized);
  assert.equal(legacy.nextStep,readiness.nextStep);
 `],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});
