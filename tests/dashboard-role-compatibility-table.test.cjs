'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('managed-first capability table separates direct diagnostics and retains exact receipts',async()=>{
 const source=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8');
 const markup=fs.readFileSync(require.resolve('../dashboard/index.html'),'utf8');
 for(const label of ['Capability','Execution path','What the test checks','Result','Action'])assert.ok(markup.includes('scope="col">'+label+'<'));
 assert.match(markup,/<dialog id="role-test-dialog" aria-labelledby="role-test-title"/);
 assert.doesNotMatch(markup,/id="role-test-path"/);
 assert.match(markup,/<details id="advanced-compatibility"[^>]*>\s*<summary>Advanced Diagnostics<\/summary>/);
 assert.doesNotMatch(markup,/<details id="advanced-compatibility"[^>]*\bopen\b/);
 assert.ok(markup.indexOf('id="role-compatibility-rows"')<markup.indexOf('id="advanced-compatibility"'));
 assert.ok(markup.indexOf('id="direct-compatibility-rows"')>markup.indexOf('id="advanced-compatibility"'));
 const code=source.slice(source.indexOf('const compatibilityChecks='),source.indexOf("for(const [tab,isCompatibility]"));
 let focus,polls=0;
 const make=()=>({children:[],dataset:{},hidden:false,open:false,value:'',attrs:{},append(...nodes){this.children.push(...nodes)},
  replaceChildren(...nodes){this.children=[...nodes];},contains(n){return !!n&&this.children.some(c=>c===n||c.contains(n));},
  setAttribute(k,v){this.attrs[k]=v;},addEventListener(type,cb){this[type]=cb;},focus(){focus=this;},showModal(){this.open=true;},close(){this.open=false;}});
 const ids=Object.fromEntries(['ai-connections','role-compatibility','role-compatibility-model','role-compatibility-rows','role-compatibility-table',
  'role-compatibility-status','role-test-form','role-test-dialog','role-test-review','role-test-submit','role-test-cancel','role-test-scope',
  'role-test-feedback','role-test-results-status','role-tests-refresh','advanced-compatibility','direct-compatibility-rows'].map(id=>[id,make()]));
 ids['role-compatibility-model'].selectedOptions=[{value:JSON.stringify(['opencode','local/qwen'])}];
 const one={capability:'read',executionPath:'direct',label:'Read and report',pathLabel:'Direct runtime',runnable:true,
  reason:'Run check',version:'v1',profileIdentity:'direct-profile',runtimeFingerprint:'a'.repeat(64)};
 const unsupported={...one,executionPath:'managed-worker',pathLabel:'Managed worker',runnable:false,reason:'No managed test.',version:'m1',profileIdentity:'worker-profile'};
 const coordinator={...one,capability:'delegate',executionPath:'managed-coordinator',label:'Delegate and collect',
  pathLabel:'Managed coordinator',version:'c1',profileIdentity:'coordinator-profile'};
 const model={id:'local/qwen',checks:[one,unsupported,coordinator,unsupported]}; // Duplicate must not create a second managed row.
 const runtimeInventory=new Map([['opencode',{id:'opencode',capabilityCompatibility:{models:[model]}}]]);
 const owner={canRunRoleTests:true},stale=new Set(),requests=[];
 const fixed={runtime:'opencode',model:model.id,capability:'read',executionPath:'direct',version:'v1',profileIdentity:'direct-profile',runtimeFingerprint:'a'.repeat(64)};
 const passed={taskId:'1234567890',finishedAt:'2026-01-01T00:00:00.000Z'};
 let results=[{...fixed,executionPath:'managed-worker',latest:{result:'passed'}},
  {...fixed,profileIdentity:'wrong',latest:{result:'passed'}},{...fixed,version:'old',latest:{result:'passed'}}];
 const context=vm.createContext({get:id=>ids[id],document:{createElement:make,get activeElement(){return focus;}},
  settings:owner,runtimeInventory,runtimeLabels:{opencode:'OpenCode'},failedReadinessChecks:stale,resetComplete:false,
  setTimeout(){return ++polls;},clearTimeout(){},async read(url,opts){
   requests.push({url,body:opts?.body?JSON.parse(opts.body):null});
   if(opts?.method==='POST'){results.push({...fixed,latest:{taskId:'abcdefabcd',running:true}});return {taskId:'abcdefabcd'};}
   return {tests:results};
  }});
 vm.runInContext(code+'\nbindCompatibilityTests();renderCompatibilityRows();',context);
 const row=i=>ids['role-compatibility-rows'].children[i],action=i=>row(i).children[4].children[0],result=i=>row(i).children[3];
 const direct=()=>ids['direct-compatibility-rows'].children[0],directAction=()=>direct().children[4].children[0],directResult=()=>direct().children[3];
 await ids['role-tests-refresh'].click();
 assert.deepEqual(ids['role-compatibility-rows'].children.map(r=>r.children[0].textContent),['Read and report','Edit','Run checks','Delegate and collect']);
 assert.deepEqual(ids['role-compatibility-rows'].children.map(r=>r.children[1].textContent),['Managed worker','Managed worker','Managed worker','Managed coordinator']);
 assert.equal(result(0).textContent,'N/A');assert.equal(directResult().textContent,'N/A');
 assert.equal(action(0).disabled,true);assert.equal(action(1).disabled,true);assert.equal(action(2).disabled,true);
 assert.equal(row(0).children[4].children[1].textContent,'No managed test.');
 assert.equal(ids['advanced-compatibility'].open,false);
 ids['advanced-compatibility'].open=true;
 directAction().click();assert.equal(requests.filter(r=>r.body).length,0);
 assert.equal(focus,ids['role-test-cancel']);assert.match(ids['role-test-review'].textContent,/local\/qwen/);
 await ids['role-test-form'].submit({preventDefault(){}});
 assert.deepEqual(requests.find(r=>r.body),{url:'/api/capability-tests',body:{runtime:'opencode',model:model.id,
  capability:'read',executionPath:'direct',runtimeFingerprint:'a'.repeat(64)}});
 assert.equal(directResult().textContent,'N/A');
 assert.match(directAction().textContent,/^Running/);
 assert.equal(result(0).textContent,'N/A');
 assert.ok(polls>0);
 results=[{...fixed,latest:{result:'failed',reason:'Native evidence missing'},lastPass:passed},
  {...fixed,capability:'delegate',executionPath:'managed-coordinator',version:'c1',profileIdentity:'coordinator-profile',latest:{result:'passed',reason:'Verified managed handoff'}}];
 await ids['role-tests-refresh'].click();
 assert.equal(directResult().textContent,'Failed');
 assert.match(directResult().children[0].textContent,/Last pass:/);
 assert.match(direct().children[4].children[1].textContent,/Native evidence missing/);
 assert.equal(result(0).textContent,'N/A');assert.equal(result(3).textContent,'Passed');
 action(3).click();assert.match(ids['role-test-scope'].textContent,/fresh isolated Herdr session/);
 assert.match(ids['role-test-scope'].textContent,/Codex is only its test specialist/);
 ids['role-test-cancel'].click();
 assert.equal(requests.filter(r=>r.body).length,1);
 assert.equal(result(2).textContent,'N/A');
 stale.add('opencode');vm.runInContext('renderCompatibilityRows();',context);
 assert.equal(directAction().disabled,true);assert.equal(action(3).disabled,true);
 owner.canRunRoleTests=false;await ids['role-tests-refresh'].click();
 assert.match(ids['role-test-results-status'].textContent,/normal owner dashboard/);
});

test('connection availability is independent of role assignment; stale and cached checks are not ready',()=>{
 const source=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8');
 const markup=fs.readFileSync(require.resolve('../dashboard/index.html'),'utf8');
 const helpers=source.slice(source.indexOf('const readinessNotes ='),source.indexOf('function makeConnectionRow('))+
  source.slice(source.indexOf('const isReadyConnection='),source.indexOf('function renderConnection('));
 const ctx=vm.createContext({});vm.runInContext(helpers,ctx);
 for(const label of ['ready','managed_v2_role_needed','managed_v2_read_ready','managed_v2_edit_ready']){
  const summary=vm.runInContext('connectionPresentation('+JSON.stringify({readiness:label,assignment:{roles:[]}})+')',ctx);
  assert.equal(summary.ready,true);
  assert.equal(summary.title,'Available');
  assert.doesNotMatch(summary.note,/role|agent|engineer/i);
 }
 assert.equal(vm.runInContext("connectionPresentation({readiness:'ready'},true).ready",ctx),false);
 assert.equal(vm.runInContext("connectionPresentation({readiness:'ready',cached:true}).ready",ctx),false);
 assert.equal(vm.runInContext("connectionPresentation({readiness:'integration_missing'}).ready",ctx),false);
 assert.match(markup,/id="ai-ready-heading">Ready to use</);
 assert.match(markup,/id="ai-not-ready-heading">Not ready</);
 assert.match(markup,/id="role-compatibility-tab"/);
 assert.doesNotMatch(source,/Model verified . role required|Open one-file task/);
});

test('only approved initial view aliases change navigation and neither starts a test',()=>{
 const source=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8');
 const init=source.slice(source.indexOf('function openInitialConnectionsView(){'),source.indexOf("get('role-compatibility-model').addEventListener"));
 function open(view,hash=''){
  const calls=[],location={hash,search:'?view='+view,pathname:'/'};
  const window={history:{replaceState(...args){calls.push(['url',args[2]]);}}};
  const context=vm.createContext({URLSearchParams,location,window,showConnectionView(show,options){calls.push(['view',show,options.refresh]);}});
  vm.runInContext(init+'\nopenInitialConnectionsView();',context);
  return calls;
 }
 assert.deepEqual(open('connections'),[['url','/?view=connections#ai-connections'],['view',false,false]]);
 assert.deepEqual(open('role-tests'),[['url','/?view=role-tests#ai-connections'],['view',true,false]]);
 assert.deepEqual(open('untrusted'),[]);
 assert.deepEqual(open('role-tests','#workflow'),[]);
});

test('Codex read review describes the actual fixed native tool and separates managed scope',()=>{
 const source=fs.readFileSync(require.resolve('../dashboard/app.js'),'utf8');
 const code=source.slice(source.indexOf('const compatibilityChecks='),source.indexOf('let compatibilityTests='));
 const ctx=vm.createContext({});vm.runInContext(code,ctx);
 const direct=vm.runInContext("capabilityReviewScope('codex',{executionPath:'direct',capability:'read'})",ctx);
 assert.match(direct,/fixed MCP tool.*synthetic file.*Herdr does not start/);
 assert.doesNotMatch(direct,/without tools|synthetic text/);
 const managed=vm.runInContext("capabilityReviewScope('codex',{executionPath:'managed-worker',capability:'read'})",ctx);
 assert.match(managed,/isolated Herdr session.*actual worker report/);
 assert.match(vm.runInContext('compatibilityChecks.read.managed',ctx),/native read.*actual report/);
});
