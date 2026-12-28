'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {checkLocalModels}=require('../dashboard/connections/local-models.cjs');
test('reads Ollama models and llama.cpp models without redirects or credentials',async()=>{
 const calls=[];
 const output=await checkLocalModels(async(url,opts)=>{
  calls.push(url);
  assert.equal(opts.redirect,'error');
  assert.ok(opts.signal);
  assert.deepEqual(opts.headers,{Accept:'application/json'});
  if(url.includes(':11434/'))return Response.json({models:[{name:'qwen:3b'},{name:'qwen:3b'}]});
  if(url.includes(':18082/'))return Response.json({data:[{id:'qwen-local'},{id:'C:/Users/private/model.gguf'}]});
  throw new Error('connection refused');
 });
 assert.deepEqual(output,[
  {name:'Ollama',servers:[{endpoint:'http://127.0.0.1:11434',models:['qwen:3b']}]},
  {name:'llama.cpp',servers:[{endpoint:'http://127.0.0.1:18082',models:['qwen-local']}]}
 ]);
 assert.deepEqual(calls,['http://127.0.0.1:11434/api/tags','http://127.0.0.1:18082/v1/models','http://127.0.0.1:8082/v1/models','http://127.0.0.1:8080/v1/models']);
});
test('distinguishes an empty valid catalog from an unavailable endpoint',async()=>{
 const r=await checkLocalModels(async url=>url.includes(':11434/')?Response.json({models:[]}):
   url.includes(':8080/')?Response.json({status:'ok'}):new Response('not ready',{status:503}));
 assert.deepEqual(r[0].servers,[{endpoint:'http://127.0.0.1:11434',models:[]}]);
 assert.deepEqual(r[1].servers,[]);
});
test('rejects oversized or malformed responses',async()=>{
 const r=await checkLocalModels(async url=>url.includes(':11434/')?new Response('x'.repeat(131073)):new Response('{'));
 assert.deepEqual(r.map(x=>x.servers),[[],[]]);
});

test('uses numeric model metadata and exposes only a matching file basename',async()=>{
 const r=await checkLocalModels(async url=>{
  if(url==='http://127.0.0.1:18082/v1/models')return Response.json({data:[
   {id:'qwen-local',meta:{n_params:3397103616,size:2098976768,n_ctx_train:32768}}]});
  if(url==='http://127.0.0.1:18082/props')return Response.json({
   model_alias:'qwen-local',model_path:'C:\\Users\\private\\qwen2.5-coder-3b-instruct-q4_k_m.gguf',
   default_generation_settings:{n_ctx:1024},chat_template:'do not expose'});
  throw new Error('unreachable');
 });
 assert.deepEqual(r[1].servers[0].specs['qwen-local'],{
  name:'qwen2.5-coder-3b-instruct-q4_k_m',parameters:3397103616,sizeBytes:2098976768,
  trainingContext:32768,runningContext:1024
 });
 assert.equal(JSON.stringify(r).includes('private'),false);
 assert.equal(JSON.stringify(r).includes('chat_template'),false);
});
test('does not associate properties with a different model alias',async()=>{
 const r=await checkLocalModels(async url=>{
  if(url==='http://127.0.0.1:18082/v1/models')return Response.json({data:[{id:'local',meta:{n_params:3000000000}}]});
  if(url==='http://127.0.0.1:18082/props')return Response.json({model_alias:'other',model_path:'other.gguf'});
  throw new Error('unreachable');
 });
 assert.deepEqual(r[1].servers[0].specs.local,{parameters:3000000000});
});
