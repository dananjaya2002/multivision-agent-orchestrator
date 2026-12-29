'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {wrappedRead,outputHasExactMarker}=require('../src/evidence/managed-codex-proof.cjs');
const simple='const r = await tools.mcp__mvread__read_fixture({}); text(r);';
const formatted='const r = await tools.mcp__mvread__read_fixture({}); for (const c of (r?.content ?? [])) if (c.type === "text") text(c.text); text(JSON.stringify(r));';
const marker='MV-0123456789ABCDEF01234567';
const call=input=>({type:'custom_tool_call',name:'exec',input});
test('accept only one fixed read with bounded result formatting',()=>{
 assert.equal(wrappedRead(call(simple)),true);assert.equal(wrappedRead(call(formatted)),true);
 for(const input of [simple+'await tools.exec_command({cmd:"dir"});',simple+simple,formatted.replace('c.text','await tools.exec_command({cmd:"dir"})'),simple.replace('{}','{path:"other"}'),simple.replace('read_fixture','other')])assert.equal(wrappedRead(call(input)),false);
});
test('wrapped output must contain the exact actual native tool result',()=>{
 const part=text=>({type:'input_text',text});
 const value=JSON.stringify({content:[{type:'text',text:marker}]});
 assert.equal(outputHasExactMarker([part('Script completed'),part(value)],marker),true);
 assert.equal(outputHasExactMarker([part('Script completed'),part(marker),part(value)],marker),true);
 assert.equal(outputHasExactMarker([part('Script completed'),part('incorrect'),part(value)],marker),false);
 assert.equal(outputHasExactMarker([part('Script completed'),part(JSON.stringify({content:[{type:'text',text:marker}],isError:true}))],marker),false);
 assert.equal(outputHasExactMarker([part(marker)],marker),false);
});

test('tool metadata discovery is allowed only without invoking tools',()=>{
 const {isCatalogOnly}=require('../src/evidence/managed-codex-proof.cjs');
 const metadata='const x = ALL_TOOLS.filter(t => t.name.includes("mvread") && t.name.includes("read_fixture")); text(x);';
 assert.equal(isCatalogOnly(call(metadata)),true);
 assert.equal(isCatalogOnly(call('const xs = ALL_TOOLS.filter(x => x.name.includes("mvread") && x.description.includes("read_fixture")); text(xs);')),true);
 assert.equal(isCatalogOnly(call('const xs = ALL_TOOLS.filter(x => x.name.includes("mvread")); text(xs); tools.exec_command({cmd:"dir"});')),false);
 assert.equal(isCatalogOnly(call(metadata+'await tools.exec_command({cmd:"dir"});')),false);
 assert.equal(isCatalogOnly(call(metadata.replace('t.name.includes("mvread")','tools.exec_command({cmd:"dir"})'))),false);
});
test('real content iteration and plain text rendering require the trusted receipt',()=>{
 const rendered='const result = await tools.mcp__mvread__read_fixture({}); for (const c of result.content ?? []) { if (c.type === "text") text(c.text); else if (c.type === "image") image(c); }';
 assert.equal(wrappedRead(call(rendered)),true);
 assert.equal(wrappedRead(call(rendered+' tools.exec_command({cmd:"dir"});')),false);
 assert.equal(wrappedRead(call(rendered+' require("fs");')),false);
 assert.equal(wrappedRead(call(rendered+' result.constructor;')),false);
 const plain=[{type:'input_text',text:'Script completed'},{type:'input_text',text:marker}];
 assert.equal(outputHasExactMarker(plain,marker),false);
 assert.equal(outputHasExactMarker(plain,marker,{trustedReceipt:true}),true);
 assert.equal(outputHasExactMarker(plain,'different',{trustedReceipt:true}),false);
});

test('accept exact native metadata regex without allowing arbitrary functions or tools',()=>{
 const {isCatalogOnly}=require('../src/evidence/managed-codex-proof.cjs');
 const input='const xs = ALL_TOOLS.filter(x => /mvread.*read_fixture|read_fixture/i.test(x.name + " " + x.description)); text(xs);';
 assert.equal(isCatalogOnly(call(input)),true);
 assert.equal(isCatalogOnly(call(input+' tools.exec_command({cmd:"dir"});')),false);
 assert.equal(isCatalogOnly(call(input.replace('x.description','tools.exec_command({cmd:"dir"})'))),false);
 assert.equal(isCatalogOnly(call(input.replace('text(xs)','text(globalThis)'))),false);
});
test('a recovered coordinator must retain the same scoped handoff, collect and release exactly once',()=>{
 const {coordinatorHandoff}=require('../src/evidence/managed-codex-proof.cjs');
 const row=(tool,status='completed')=>({tool,status});
 const events=[row('list_workers'),row('request_worker'),row('delegate_worker','failed'),row('worker_status'),
  row('read_worker_report','failed'),row('list_workers'),row('worker_status'),row('read_worker_report'),row('release_worker')];
 assert.equal(coordinatorHandoff(events,true),true);
 assert.equal(coordinatorHandoff(events,false),false);
 assert.equal(coordinatorHandoff(events.filter(x=>x.tool!=='release_worker'),true),false);
 assert.equal(coordinatorHandoff([...events,row('delegate_worker')],true),false);
 assert.equal(coordinatorHandoff([...events,row('request_worker')],true),false);
 assert.equal(coordinatorHandoff([row('request_worker'),row('delegate_worker'),row('read_worker_report'),row('release_worker')],false),true);
});

test('only the exact observed continuation may complete the same coordinator transcript',()=>{
 const crypto=require('node:crypto'),{extractTurns,recoveryMatches,coordinatorHandoff}=require('../src/evidence/managed-codex-proof.cjs');
 const task={id:'123456789a',goal:'Synthetic read',ceoDispatchAttempt:{state:'observed',turnTag:'HERDR CEO TURN ID: '+'c'.repeat(24)}};
 const continuation='Continue the existing task '+task.id+' after a native specialist approval pause. The owner already submitted and approved this task; do not call multivision_work_here. The existing assignment(s) for notetaker have been observed. Use list_workers, worker_status and read_worker_report to collect those exact assignments; do not resend or replace them. Verify their actual evidence, release completed owned workers through the scoped broker, and then complete the remaining owner-required roles. Tell the owner if evidence is blocked. Do not approve prompts, edit files yourself, or exceed the original directory and capability scope. Original goal: '+task.goal+'\n\n'+task.ceoDispatchAttempt.turnTag;
 task.ceoDispatchAttempt.promptHash=crypto.createHash('sha256').update(continuation).digest('hex');
 const event=(type,turn_id,more={})=>({type:'event_msg',payload:{type,turn_id,...more}});
 const msg=(role,text,phase)=>({type:'response_item',payload:{type:'message',role,phase,content:[{text}]}});
 const ctx=(turn_id,model='selected')=>({type:'turn_context',payload:{turn_id,model}});
 const tool=(id,tool,status='completed')=>event('item_completed',id,{item:{type:'McpToolCall',server:'multivision_ceo',tool,status}});
 const first=[msg('assistant','ROLE_READY_TEST'),event('task_started','one'),msg('user','initial'),ctx('one'),
  tool('one','request_worker'),tool('one','delegate_worker','failed'),msg('assistant','blocked','final_answer'),event('task_complete','one')];
 const second=[event('task_started','two'),msg('user',continuation),ctx('two'),tool('two','read_worker_report'),tool('two','release_worker'),
  msg('assistant','MARKER: '+marker,'final_answer'),event('task_complete','two')];
 const extract=rows=>extractTurns(rows,{role:'ceo',initializationToken:'ROLE_READY_TEST'},s=>s==='initial','selected',s=>recoveryMatches(task,s));
 const good=extract([...first,...second]);assert.equal(good.recovered,true);assert.ok(coordinatorHandoff(good.native,true));
 assert.equal(extract(first),null);
 assert.equal(extract([...first,second[0],msg('user',continuation+' extra'),...second.slice(2)]),null);
 assert.equal(extract([...first,...second.slice(0,2),ctx('two','wrong'),...second.slice(3)]),null);
 assert.equal(extract([...first,...second.slice(0,3),event('exec_command_end','two'),...second.slice(3)]),null);
 assert.equal(recoveryMatches({...task,ceoDispatchAttempt:{...task.ceoDispatchAttempt,state:'pending'}},continuation),false);
});
