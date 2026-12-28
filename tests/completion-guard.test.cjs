'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {completionGaps}=require('../src/runner.cjs');
test('premature CEO final with pending allocation cannot pass completion',()=>{
 const task={mode:'implementation',specialists:['engineer'],lifecycleRequest:{role:'engineer'}};
 assert(completionGaps(task).includes('pending broker lifecycle request'));
 assert(completionGaps(task).includes('qa mandatory completion/report'));
});
test('missing delegations are incomplete even without a pending request',()=>{
 assert(completionGaps({mode:'implementation'}).length>=3);
});
test('inspection does not require implementation stages',()=>{
 assert.deepEqual(completionGaps({mode:'read_only'}),[]);
});
test('implementation requires both retrieved reports and Git handoff',()=>{
 const task={mode:'implementation',delegations:{engineer:'done',qa:'idle'},reportsRead:{engineer:'now',qa:'now'},engineerHandoff:{head:'abc',fingerprint:'one'},qaEvidence:{passed:true,commands:['node --test'],exitCodes:[0],handoffFingerprint:'one'}};
 assert.deepEqual(completionGaps(task),[]);
 delete task.reportsRead.qa;
 assert(completionGaps(task).length);
});
test('Engineer revision invalidates completed QA eligibility',()=>{
 const task={mode:'implementation',delegations:{engineer:'running',qa:'done'},reportsRead:{qa:'now'}};
 assert(completionGaps(task).includes('engineer mandatory completion/report'));
});
const {parseQa,validQa}=require('../src/evidence/completion-evidence.cjs');
test('evidence compatibility path resolves from an unrelated spaced directory',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'evidence fixture '));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.resolve(__dirname,'..');
 const script="const path=require('node:path'),assert=require('node:assert/strict');const root=process.argv[1];const old=require(path.join(root,'src/execution-verification.cjs'));const current=require(path.join(root,'src/evidence/execution-verification.cjs'));assert.strictEqual(old,current);assert.equal(require.cache[require.resolve(path.join(root,'src/agent-adapters.cjs'))],undefined);";
 const result=spawnSync(process.execPath,['-e',script,root],{cwd:dir,encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
test('failed QA cannot pass; revised handoff requires fresh retesting',()=>{
 const handoff={fingerprint:'first'};
 const task={engineerHandoff:handoff,qaEvidence:parseQa('HERDR_QA_RESULT: {"passed":false,"commands":["node --test"],"exitCodes":[1]}',handoff)};
 assert.equal(validQa(task),false);
 task.qaEvidence=parseQa('HERDR_QA_RESULT: {"passed":true,"commands":["node --test"],"exitCodes":[0]}',handoff);
 assert.equal(validQa(task),true);
 task.engineerHandoff={fingerprint:'revised'};
 assert.equal(validQa(task),false);
 task.qaEvidence=parseQa('HERDR_QA_RESULT: {"passed":true,"commands":["node --test"],"exitCodes":[0]}',task.engineerHandoff);
 assert.equal(validQa(task),true);
});
test('missing, malformed and ambiguous QA evidence fails closed',()=>{
 for(const text of ['', 'HERDR_QA_RESULT: {}','HERDR_QA_RESULT: {}\nHERDR_QA_RESULT: {}'])
 assert.equal(parseQa(text,{fingerprint:'x'}),null);
});
test('delayed broker acknowledgment remains incomplete throughout pending operation',async()=>{
 const task={mode:'implementation',lifecycleRequest:{role:'engineer'}};
 const operation=new Promise(resolve=>setTimeout(()=>{delete task.lifecycleRequest;resolve();},15));
 assert(completionGaps(task).includes('pending broker lifecycle request'));
 await operation;
 assert(completionGaps(task).includes('engineer mandatory completion/report'));
});
test('synthetic acceptance QA format validates both commands and handoff',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const text=fs.readFileSync(path.join(__dirname,'fixtures/qa-result-synthetic.txt'),'utf8');
 const handoff={fingerprint:'212bd89080f38019082ed5dd81319cb0ce8725b5fe5fe08097f6888a63858eb5'};
 const evidence=parseQa(text,handoff);
 assert.equal(evidence.commands.length,2);
 assert.deepEqual(evidence.exitCodes,[0,0]);
 assert.equal(validQa({engineerHandoff:handoff,qaEvidence:evidence}),true);
 assert.equal(parseQa('  0"],"exitCodes":[0,0]}',handoff),null);
});
test('QA final recovery requires matching initialization, task and checkout',()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hso-qa-final-'));
 try{
  fs.mkdirSync(path.join(home,'sessions'));
  const id='11111111-1111-1111-1111-111111111111',cwd=path.join(home,'repo');
  const record={cwd,initializationToken:'ROLE_READY_fixture'};
  const task={id:'abc1234567',projectKey:'test'};
  const message=(role,text,phase)=>({type:'response_item',payload:{type:'message',role,phase,content:[{text}]}});
  const rows=[{type:'session_meta',payload:{id,cwd}},
   message('assistant','ROLE_READY_fixture','final_answer'),
   message('user','TASK abc1234567 / PROJECT test / ROLE qa'),
   message('assistant','HERDR_QA_RESULT: {"passed":true,"commands":["node --test"],"exitCodes":[0]}','final_answer')];
  fs.writeFileSync(path.join(home,'sessions','rollout-'+id+'.jsonl'),rows.map(JSON.stringify).join('\n'));
  const {qaFinal}=require('../src/evidence/qa-transcript.cjs');
  assert.match(qaFinal(record,task,home),/^HERDR_QA_RESULT:/);
  assert.equal(qaFinal({...record,initializationToken:'wrong'},task,home),null);
  assert.equal(qaFinal(record,{...task,id:'different'},home),null);
  assert.equal(qaFinal({...record,cwd:home},task,home),null);
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});
test('QA boundaries permit named new tests but protect preexisting tests and implementation',()=>{
 const {qaCompatible}=require('../src/tasks/git-checkpoint.cjs');
 const handoff={head:'a',branch:'b',manifest:{'math.cjs':'source','tests/old.test.cjs':'old'}};
 const current={...handoff,manifest:{...handoff.manifest,'tests/new.test.cjs':'new'}};
 assert.equal(qaCompatible(handoff,current,['tests/new.test.cjs']),true);
 assert.equal(qaCompatible(handoff,current,[]),false);
 current.manifest['math.cjs']='changed';
 assert.equal(qaCompatible(handoff,current,['tests/new.test.cjs']),false);
 current.manifest['math.cjs']='source';
 current.manifest['tests/old.test.cjs']='changed';
 assert.equal(qaCompatible(handoff,current,['tests/new.test.cjs','tests/old.test.cjs']),false);
});
test('large session metadata remains verifiable',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'hso-large-meta-'));
 try{
 fs.mkdirSync(path.join(home,'sessions'));
 const id='22222222-2222-2222-2222-222222222222';
 fs.writeFileSync(path.join(home,'sessions','rollout-'+id+'.jsonl'),JSON.stringify({type:'session_meta',payload:{id,cwd:home,extra:'x'.repeat(20000)}})+'\n');
 assert.equal(require('../src/sessions/saved-role-session.cjs').verifyTranscript(id,home,home),true);
 }finally{fs.rmSync(home,{recursive:true,force:true});}
});
