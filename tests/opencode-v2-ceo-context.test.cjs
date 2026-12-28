'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {ceoContextProfile}=require('../src/runtimes/opencode-v2-ceo-context.cjs');
const model={context:4096,id:'localtrial/qwen3-instruct-4b',baseURL:'http://127.0.0.1:18084/v1'};
const response=n=>new Response(JSON.stringify({default_generation_settings:{n_ctx:n}}));
test('verified local context sets a bounded output allowance and room for compaction',async()=>{
 const r=await ceoContextProfile(model,{fetchProps:async(url,o)=>{
  a.equal(url,'http://127.0.0.1:18084/props');a.equal(o.redirect,'error');
  return response(8192);
 }});
 a.deepEqual(r.limit,{context:8192,input:7168,output:1024});
 a.equal(r.compaction.auto,true);a.equal(r.compaction.background,false);
 a.ok(r.compaction.buffer+r.compaction.keep.tokens<r.limit.input);
});
test('observed smaller windows and unavailable metadata fail conservatively',async()=>{
 a.equal((await ceoContextProfile(model,{fetchProps:async()=>response(2048)})).limit.context,2048);
 a.equal((await ceoContextProfile(model,{fetchProps:async()=>response(0)})).limit.context,4096);
 a.equal((await ceoContextProfile(model,{fetchProps:async()=>response(65536)})).limit.context,8192);
});
test('foreign and mismatched provider addresses are not contacted',async()=>{
 let called=false;const r=await ceoContextProfile({...model,baseURL:'https://example.invalid/v1'},{fetchProps:async()=>{called=true;}});
 a.equal(called,false);a.equal(r.limit.context,4096);
});