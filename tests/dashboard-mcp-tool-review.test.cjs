'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {createReview}=require('../dashboard/connections/mcp-tool-review.cjs');
const checkout={schema:1,path:path.resolve('fixture'),device:'8',inode:'13'};
const transport={schema:1,command:process.execPath,commandSha256:'a'.repeat(64),args:[path.resolve('fixture.cjs')],cwd:checkout.path,scriptSha256:'b'.repeat(64)};
const catalog={catalogFingerprint:'c'.repeat(64),tools:[
 {name:'lookup',descriptorFingerprint:'d'.repeat(64),descriptor:{name:'lookup',description:'Read the fixture'}},
 {name:'extra',descriptorFingerprint:'e'.repeat(64),descriptor:{name:'extra',description:'Another tool'}}
]};
const body={action:'prepare',role:'maker',revision:'1'.repeat(64),server:'fixture'};
function fixture(){
 let current=checkout,registered=transport,available=catalog,now=1000,reads=0,starts=0,saves=0,saved;
 const review=createReview({
  readTarget:async()=>({owner:'owner',enrollmentId:'enrollment',checkout:current,profileIdentity:'f'.repeat(64)}),
  readRegistration:async()=>{reads++;return registered;},
  inspectCatalog:async()=>{starts++;return available;},
  persist:async(_review,selection)=>{saves++;saved=selection;return {changed:true,revision:'2'.repeat(64)};},
  now:()=>now
 });
 return {review,counts:()=>({reads,starts,saves}),saved:()=>saved,setCheckout:v=>{current=v;},setTransport:v=>{registered=v;},
  setCatalog:v=>{available=v;},expire:()=>{now+=180001;}};
}
test('prepare never starts MCP, catalog needs exact transport review, apply rechecks and pins only selected tools',async()=>{
 const f=fixture(),prepared=await f.review(body);
 assert.equal(prepared.stage,'transport');assert.equal(f.counts().starts,0);
 await assert.rejects(()=>f.review({action:'catalog',review:'invented'}));
 assert.equal(f.counts().starts,0);
 const listed=await f.review({action:'catalog',review:prepared.review});
 assert.equal(listed.stage,'catalog');assert.notEqual(listed.review,prepared.review);assert.equal(f.counts().starts,1);
 assert.deepEqual(listed.tools.map(x=>x.name).sort(),['extra','lookup']);
 assert.ok(!JSON.stringify(listed).includes('fixture.cjs'));
 const accepted=await f.review({action:'apply',review:listed.review,tools:['lookup']});
 assert.deepEqual(accepted,{changed:true,revision:'2'.repeat(64)});
 assert.equal(f.counts().starts,2);assert.equal(f.counts().saves,1);
 assert.deepEqual(f.saved(),{schema:1,server:'fixture',checkout,profile:{schema:1,transport,catalogFingerprint:catalog.catalogFingerprint,tools:[{name:'lookup',descriptorFingerprint:'d'.repeat(64)}]}});
 await assert.rejects(()=>f.review({action:'apply',review:listed.review,tools:['lookup']}));
 assert.equal(f.counts().saves,1);
});
test('stale owner checkout, transport, catalog, unknown tools and expired review never write',async()=>{
 for(const mutate of ['checkout','transport','catalog','unknown','expired']){
  const f=fixture(),prepared=await f.review(body);
  const listed=await f.review({action:'catalog',review:prepared.review});
  if(mutate==='checkout')f.setCheckout({...checkout,inode:'14'});
  if(mutate==='transport')f.setTransport({...transport,commandSha256:'9'.repeat(64)});
  if(mutate==='catalog')f.setCatalog({...catalog,catalogFingerprint:'9'.repeat(64)});
  if(mutate==='expired')f.expire();
  await assert.rejects(()=>f.review({action:'apply',review:listed.review,tools:[mutate==='unknown'?'unlisted':'lookup']}));
  assert.equal(f.counts().saves,0);
 }
 const f=fixture(),prepared=await f.review(body),listed=await f.review({action:'catalog',review:prepared.review});
 await f.review({action:'apply',review:listed.review,tools:[]});
 assert.deepEqual(f.saved().profile.tools,[]);
});

test('owner HTTP review persists one scoped transport, rejects legacy widening and records explicit zero scope', {timeout:40000,skip:process.platform!=='win32'},async t=>{
 const fs=require('node:fs'),os=require('node:os'),{spawn,spawnSync}=require('node:child_process');
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'mv-scope-review-'))),project=path.join(dir,'project'),data=path.join(dir,'private');
 fs.mkdirSync(project);require('./helpers/private-data-dir.cjs').securePrivateDataDir(data);
 const preload=path.join(dir,'fixture.cjs'),callsFile=path.join(dir,'catalog-calls.txt'),mockHerdr=path.join(dir,'mock-herdr.cjs'),script=path.join(dir,'inert.cjs');
 fs.writeFileSync(script,'// inert fixture; never started');
 fs.writeFileSync(mockHerdr,'console.log(JSON.stringify({status:"stopped",running:false}));');
 const localTransport={...transport,command:process.execPath,args:[script],cwd:project};
 fs.writeFileSync(preload,'Object.defineProperty(process.stdin,"isTTY",{value:true});Object.defineProperty(process.stdout,"isTTY",{value:true});'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/codex-mcp-registration.cjs'))+').registeredTransport=async()=>('+JSON.stringify(localTransport)+');'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/mcp-tool-proxy.cjs'))+').inspectCatalog=async()=>{require("node:fs").appendFileSync('+JSON.stringify(callsFile)+',"start\\n");return '+JSON.stringify(catalog)+';};'+
  'require('+JSON.stringify(require.resolve('../dashboard/connections/model-catalog.cjs'))+').listCodexModels=async()=>[{id:"fixture-model",efforts:["low"]}];'+
  'require('+JSON.stringify(require.resolve('../src/runtimes/codex-cli.cjs'))+').listMcpServers=async()=>[{name:"fixture",enabled:true},{name:"other",enabled:true}];');
 const env={...process.env,HSO_TEST_MODE:'1',HSO_DATA_DIR:data,CODEX_HOME:path.join(dir,'codex'),HSO_MOCK_HERDR:mockHerdr,HSO_CLIENT_CREDENTIAL_FILE:''};
 for(const key of Object.keys(env))if(key.startsWith('HERDR_')||key==='HSO_CONFIG')delete env[key];
 const cli=require.resolve('../src/cli.cjs'),children=new Set();
 t.after(async()=>{for(const child of children)if(child.exitCode===null&&child.signalCode===null){const done=new Promise(r=>child.once('exit',r));child.kill();await done;}fs.rmSync(dir,{recursive:true,force:true});});
 const init=spawnSync(process.execPath,[cli,'init','demo',project],{cwd:dir,env,encoding:'utf8',timeout:15000});
 assert.equal(init.status,0,init.stderr);
 const config=JSON.parse(init.stdout).config,cfg=JSON.parse(fs.readFileSync(config,'utf8'));
 const role=cfg.agents.find(a=>a.role==='engineer');
 Object.assign(role,{harness:'codex',model:'fixture-model',effort:'low',appsEnabled:false,mcpSelectionOnly:true,mcpServers:{fixture:true,multivision:false}});
 cfg.autoStartHerdrServer=false;
 fs.writeFileSync(config,JSON.stringify(cfg));
 function start(args){
  return new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,['--require',preload,cli,'dashboard',...args],{cwd:dir,env,windowsHide:true,stdio:['pipe','pipe','pipe']});children.add(child);
   let out='',err='';const timer=setTimeout(()=>reject(Error('Fixture dashboard did not start')),10000);
   child.stderr.on('data',x=>err+=x);
   child.on('error',error=>{clearTimeout(timer);reject(error);});
   child.on('exit',code=>{clearTimeout(timer);reject(Error('Fixture dashboard exited '+code+' '+err));});
   child.stdout.on('data',x=>{out+=x;const m=out.match(/Open privately: (http:\/\/127\.0\.0\.1:\d+)\/#k=([A-Za-z0-9_-]{22})/);
    if(m){clearTimeout(timer);resolve({origin:m[1],key:m[2]});}});
  });
 }
 const dash=await start(['demo']),preview=await start(['preview','demo']),overview=await start([]);
 const headers=d=>({'X-Herdr-Dashboard':'1','X-MultiVision-Owner':d.key});
 const post=(d,route,body,extra={})=>fetch(d.origin+route,{method:'POST',headers:{...headers(d),Origin:d.origin,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
 const get=(d,route)=>fetch(d.origin+route,{headers:headers(d)});
 const revision=require('../dashboard/role-settings.cjs').revision;
 const route='/api/mcp-tool-review',prepare=()=>({action:'prepare',role:'engineer',revision:revision(config),server:'fixture'});
 assert.equal((await post(preview,route,prepare())).status,403);
 assert.equal((await post(overview,route,prepare())).status,403);
 assert.equal((await post(dash,route,prepare(),{'X-MultiVision-Owner':'0'.repeat(22)})).status,403);
 assert.equal((await post(dash,route,prepare(),{Origin:'http://127.0.0.1:1'})).status,403);
 assert.equal((await post(dash,route,{...prepare(),role:'ceo'})).status,409);
 assert.equal(fs.existsSync(callsFile),false);
 const original=fs.readFileSync(config,'utf8');
 let prepared=await post(dash,route,prepare());assert.equal(prepared.status,200,await prepared.clone().text());prepared=await prepared.json();
 assert.equal(prepared.stage,'transport');assert.equal(fs.existsSync(callsFile),false);
 let listed=await post(dash,route,{action:'catalog',review:prepared.review});assert.equal(listed.status,200,await listed.clone().text());listed=await listed.json();
 assert.equal(listed.stage,'catalog');assert.equal(fs.readFileSync(callsFile,'utf8'),'start\n');assert.equal(fs.readFileSync(config,'utf8'),original);
 let applied=await post(dash,route,{action:'apply',review:listed.review,tools:['lookup']});assert.equal(applied.status,200,await applied.clone().text());
 const saved=JSON.parse(fs.readFileSync(config)),updated=saved.agents.find(a=>a.role==='engineer');
 assert.equal(updated.mcpToolSelection.server,'fixture');assert.deepEqual(updated.mcpToolSelection.profile.tools,[{name:'lookup',descriptorFingerprint:'d'.repeat(64)}]);
 assert.equal(updated.mcpServers.multivision,false);assert.equal(updated.mcpServers.fixture,true);
 assert.equal(fs.readFileSync(callsFile,'utf8'),'start\nstart\n');
 const roles=(await (await get(dash,'/api/roles')).json()).agents;
 const visible=roles.find(a=>a.role==='engineer').mcpToolSelection;
 assert.deepEqual(visible,{server:'fixture',checkout:updated.mcpToolSelection.checkout.path,catalogFingerprint:'c'.repeat(64),tools:updated.mcpToolSelection.profile.tools});
 assert.equal(Object.hasOwn(visible,'profile'),false);
 const beforeWidening=fs.readFileSync(config,'utf8');
 const changed=await post(dash,'/api/role-settings',{role:'engineer',model:'fixture-model',effort:'low',revision:revision(config),selectedMcpServers:['fixture','other']});
 assert.equal(changed.status,409,await changed.clone().text());assert.equal(fs.readFileSync(config,'utf8'),beforeWidening);
 prepared=await (await post(dash,route,prepare())).json();listed=await (await post(dash,route,{action:'catalog',review:prepared.review})).json();
 applied=await post(dash,route,{action:'apply',review:listed.review,tools:[]});assert.equal(applied.status,200,await applied.clone().text());
 const zero=JSON.parse(fs.readFileSync(config)).agents.find(a=>a.role==='engineer');
 assert.deepEqual(zero.mcpToolSelection.profile.tools,[]);assert.deepEqual(zero.mcpServers,{multivision:false});
 const denied=await post(dash,'/api/role-settings',{role:'engineer',model:'fixture-model',effort:'low',revision:revision(config),selectedMcpServers:['fixture']});
 assert.equal(denied.status,409,await denied.clone().text());
});
