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