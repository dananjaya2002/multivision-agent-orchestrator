'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {reviewTransport,inspectCatalog,validateProfile,createProxy}=require('../src/runtimes/mcp-tool-proxy.cjs');
const fixtureSource=[
 "'use strict';const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline');",
 "const mode=()=>fs.existsSync('mode.txt')?fs.readFileSync('mode.txt','utf8'):'normal';",
 "const send=x=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...x})+'\\n');",
 "const tools=()=>[{name:'lookup',description:mode()==='changed'?'Changed':'Read fixture',inputSchema:{type:'object',properties:{},additionalProperties:false}},{name:'unselected',description:'Other fixture',inputSchema:{type:'object'}}];",
 "readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);fs.appendFileSync('calls.jsonl',JSON.stringify({method:m.method,name:m.params?.name,secret:process.env.MV_PROXY_TEST_SECRET||null})+'\\n');",
 "if(m.id===undefined)return;if(m.method==='initialize')return send({id:m.id,result:{protocolVersion:'2025-06-18',capabilities:mode()==='resources'?{tools:{},resources:{}}:{tools:{listChanged:true}},serverInfo:{name:'synthetic',version:'1'}}});",
 "if(m.method==='tools/list'){if(mode()==='timeout')return;return send({id:m.id,result:{tools:tools()}});}",
 "if(m.method==='tools/call'){if(mode()==='notify')send({method:'notifications/tools/list_changed'});if(mode()==='resource-result')return send({id:m.id,result:{content:[{type:'resource_link',uri:'fixture://hidden',name:'hidden'}]}});return send({id:m.id,result:{content:[{type:'text',text:'SELECTED_OK'}]}});}",
 "send({id:m.id,result:{contents:[{uri:'fixture://hidden',text:'UNAUTHORIZED'}]}});});"
].join('\n');
function fixture(t){
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'mv-mcp-proxy-test-')),proxies=[];
 t.after(async()=>{for(const proxy of proxies)await proxy.close();fs.rmSync(root,{recursive:true,force:true});});
 const script=path.join(root,'fixture.cjs');fs.writeFileSync(script,fixtureSource);
 const transport=()=>reviewTransport({command:fs.realpathSync.native(process.execPath),args:[script],cwd:root});
 const mode=value=>fs.writeFileSync(path.join(root,'mode.txt'),value);
 const calls=()=>fs.existsSync(path.join(root,'calls.jsonl'))?fs.readFileSync(path.join(root,'calls.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 return {root,script,transport,mode,calls,track:proxy=>{proxies.push(proxy);return proxy;}};
}
const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'synthetic-client',version:'1'}}};
const notice={jsonrpc:'2.0',method:'notifications/initialized'};
const request=(id,method,params)=>({jsonrpc:'2.0',id,method,...(params?{params}:{})});
async function profile(f){
 const transport=f.transport(),catalog=await inspectCatalog(transport,{timeoutMs:3000});
 return validateProfile({schema:1,transport,catalogFingerprint:catalog.catalogFingerprint,tools:catalog.tools.filter(x=>x.name==='lookup').map(({name,descriptorFingerprint})=>({name,descriptorFingerprint}))});
}
test('credential-free reviewed exact tool selection does not forward resources, sibling calls, or secrets',async t=>{
 const f=fixture(t);// Environment is checked at child, not exposed in transport.
 const prior=process.env.MV_PROXY_TEST_SECRET;process.env.MV_PROXY_TEST_SECRET='synthetic-secret';t.after(()=>{if(prior===undefined)delete process.env.MV_PROXY_TEST_SECRET;else process.env.MV_PROXY_TEST_SECRET=prior;});
 const p=await profile(f),proxy=f.track(createProxy(p,{timeoutMs:3000}));
 const hello=await proxy.handle(init);assert.deepEqual(Object.keys(hello.result.capabilities),['tools']);await proxy.handle(notice);
 const listed=await proxy.handle(request(2,'tools/list',{_meta:{progressToken:17}}));assert.deepEqual(listed.result.tools.map(x=>x.name),['lookup']);
 assert.deepEqual((await proxy.handle(request(21,'tools/list',{cursor:null,_meta:{progressToken:'bounded-token'}}))).result.tools.map(x=>x.name),['lookup']);
 for(const params of [{cursor:'more'},{cursor:''},{_meta:{progressToken:{}}},{_meta:{progressToken:1,unknown:true}},{unknown:true}])
  assert.ok((await proxy.handle(request(23,'tools/list',params))).error);
 assert.ok((await proxy.handle(request(3,'tools/call',{name:'unselected',arguments:{}}))).error);
 assert.ok((await proxy.handle(request(4,'resources/read',{uri:'fixture://hidden'}))).error);
 assert.ok((await proxy.handle(request(5,'prompts/get',{name:'hidden'}))).error);
 const allowed=await proxy.handle(request(6,'tools/call',{name:'lookup',arguments:{}}));
 assert.equal(allowed.result.content[0].text,'SELECTED_OK');
 const calls=f.calls();assert.deepEqual(calls.filter(x=>x.method==='tools/call').map(x=>x.name),['lookup']);assert.ok(calls.every(x=>x.secret===null));assert.ok(!calls.some(x=>x.method==='resources/read'||x.method==='prompts/get'));
});
test('changed catalog or executable after review fails closed before any tool call',async t=>{
 const f=fixture(t),p=await profile(f),proxy=f.track(createProxy(p,{timeoutMs:3000}));
 assert.ok((await proxy.handle(init)).result);await proxy.handle(notice);
 f.mode('changed');assert.ok((await proxy.handle(request(2,'tools/call',{name:'lookup',arguments:{}}))).error);
 assert.equal(f.calls().filter(x=>x.method==='tools/call').length,0);
 fs.appendFileSync(f.script,'\n// changed');await assert.rejects(inspectCatalog(p.transport,{timeoutMs:3000}),/transport|changed|identity/i);
});
test('resource-capable servers, malformed selection and opaque transport arguments are unsupported',async t=>{
 const f=fixture(t);f.mode('resources');
 await assert.rejects(inspectCatalog(f.transport(),{timeoutMs:3000}),/catalog|capabilit|resource|protocol/i);
 const transport=f.transport();
 assert.throws(()=>reviewTransport({command:transport.command,args:[f.script,'secret-token'],cwd:f.root}),/transport|argument/i);
 assert.deepEqual(validateProfile({schema:1,transport,catalogFingerprint:'a'.repeat(64),tools:[]}).tools,[]);assert.throws(()=>createProxy({schema:1,transport,catalogFingerprint:'a'.repeat(64),tools:[]}),/empty|disable/i);
 assert.throws(()=>validateProfile({schema:1,transport,catalogFingerprint:'a'.repeat(64),tools:[{name:'lookup',descriptorFingerprint:'b'.repeat(64)},{name:'lookup',descriptorFingerprint:'b'.repeat(64)}]}),/profile|selection/i);
});
test('server list-change notification during a call invalidates the scope rather than replaying the effect',async t=>{
 const f=fixture(t),p=await profile(f),proxy=f.track(createProxy(p,{timeoutMs:3000}));
 assert.ok((await proxy.handle(init)).result);await proxy.handle(notice);f.mode('notify');
 assert.ok((await proxy.handle(request(2,'tools/call',{name:'lookup',arguments:{}}))).error);
 assert.ok((await proxy.handle(request(3,'tools/call',{name:'lookup',arguments:{}}))).error);
 assert.deepEqual(f.calls().filter(x=>x.method==='tools/call').map(x=>x.name),['lookup']);
});
test('bounded discovery time rejects a missing catalog response without starting another server',async t=>{
 const f=fixture(t);f.mode('timeout');
 await assert.rejects(inspectCatalog(f.transport(),{timeoutMs:300}),/timeout|unavailable|catalog/i);
 assert.equal(f.calls().filter(x=>x.method==='initialize').length,1);
});
test('inline CLI handshake works for pinned 2025-11-25 and only forwards selected tool calls',async t=>{
 const {spawn}=require('node:child_process'),readline=require('node:readline');
 const f=fixture(t),p=await profile(f),entry=require.resolve('../src/runtimes/mcp-tool-proxy.cjs');
 const child=spawn(process.execPath,[entry,JSON.stringify(p)],{cwd:f.root,stdio:['pipe','pipe','pipe'],windowsHide:true});
 let pending,sequence=1;const lines=readline.createInterface({input:child.stdout});
 child.stderr.resume();
 const exited=new Promise(resolve=>child.once('close',resolve));
 t.after(async()=>{lines.close();child.stdin.end();if(child.exitCode===null){const timer=setTimeout(()=>child.kill(),3000);await exited;clearTimeout(timer);}});
 lines.on('line',line=>{const msg=JSON.parse(line);if(pending&&pending.id===msg.id){const waiting=pending;pending=null;clearTimeout(waiting.timer);waiting.resolve(msg);}});
 function rpc(method,params){
  const id=sequence++;return new Promise((resolve,reject)=>{
   pending={id,resolve,timer:setTimeout(()=>reject(Error('Proxy CLI timeout')),6000)};
   child.stdin.write(JSON.stringify(request(id,method,params))+'\n');
  });
 }
 const hello=await rpc('initialize',{...init.params,protocolVersion:'2025-11-25'});assert.equal(hello.result.protocolVersion,'2025-11-25');
 child.stdin.write(JSON.stringify(notice)+'\n');
 const tools=await rpc('tools/list',{});assert.deepEqual(tools.result.tools.map(tool=>tool.name),['lookup']);
 assert.ok((await rpc('tools/call',{name:'unselected',arguments:{}})).error);
 assert.ok((await rpc('resources/read',{uri:'fixture://hidden'})).error);
 const result=await rpc('tools/call',{name:'lookup',arguments:{}});assert.equal(result.result.content[0].text,'SELECTED_OK');
 child.stdin.end();assert.equal(await exited,0);
 assert.deepEqual(f.calls().filter(x=>x.method==='tools/call').map(x=>x.name),['lookup']);
});
test('unsupported resource result and unknown selected name fail closed',async t=>{
 const f=fixture(t),p=await profile(f);
 const invalid=f.track(createProxy({...p,tools:[{name:'unselected',descriptorFingerprint:p.tools[0].descriptorFingerprint}]},{timeoutMs:3000}));
 assert.ok((await invalid.handle(init)).error);
 const proxy=f.track(createProxy(p,{timeoutMs:3000}));assert.ok((await proxy.handle(init)).result);await proxy.handle(notice);
 f.mode('resource-result');assert.ok((await proxy.handle(request(2,'tools/call',{name:'lookup',arguments:{}}))).error);
 assert.ok((await proxy.handle(request(3,'tools/call',{name:'lookup',arguments:{}}))).error);
 assert.deepEqual(f.calls().filter(x=>x.method==='tools/call').map(x=>x.name),['lookup']);
});

test('generic shell/interpreter and package launcher names are not supported as MCP executables',()=>{
 const {argumentShape}=require('../src/config/mcp-tool-profile.cjs');
 for(const name of ['cmd.exe','powershell.exe','pwsh','bash','sh','wscript.exe','cscript.exe','rundll32.exe','mshta.exe','python3.12','npm','npx','deno','bun','wsl.exe'])
  assert.throws(()=>argumentShape(name,[]),/generic shell|interpreter|launcher/i);
});

test('transport review still rejects a directory alias rather than silently redirecting it',t=>{
 const f=fixture(t),real=path.join(f.root,'actual'),alias=path.join(f.root,'alias');
 fs.mkdirSync(real);
 fs.symlinkSync(real,alias,process.platform==='win32'?'junction':'dir');
 const command=fs.realpathSync.native(process.execPath);
 assert.equal(reviewTransport({command,args:[f.script],cwd:real}).cwd,real);
 assert.throws(()=>reviewTransport({command,args:[f.script],cwd:alias}),/directory identity/);
 assert.deepEqual(f.calls(),[]);
});
