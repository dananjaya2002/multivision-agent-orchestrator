'use strict';
// Owner-approved global vocabulary: each entry is one exact literal invocation.
// The list is not a shell execution permit. Native runtimes remain authoritative.
const {CAPABILITIES,capabilitiesFor}=require('./permission-profiles.cjs');
const DIRECTORY_FILE_POLICY='owner-approved-capability-v1';
const own=(o,k)=>!!o&&Object.hasOwn(o,k);
const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...k].sort().join(',');
const CHECKS=Object.freeze([
 ['npm-test','npm test',['npm','test']],
 ['npm-lint','npm run lint',['npm','run','lint']],
 ['npm-typecheck','npm run typecheck',['npm','run','typecheck']],
 ['npm-check','npm run check',['npm','run','check']],
 ['pnpm-test','pnpm test',['pnpm','test']],
 ['yarn-test','yarn test',['yarn','test']],
 ['python-pytest','python -m pytest',['python','-m','pytest']],
 ['php-artisan-test','php artisan test',['php','artisan','test']],
 ['composer-test','composer test',['composer','test']],
 ['dotnet-test','dotnet test',['dotnet','test']],
 ['go-test','go test ./...',['go','test','./...']],
 ['cargo-test','cargo test',['cargo','test']]
].map(([id,label,argv])=>Object.freeze({id,label,command:argv.join(' '),argv:Object.freeze(argv)})));
const byId=new Map(CHECKS.map(x=>[x.id,x]));
function validate(value){
 if(!exact(value,['schema','profiles','enabledChecks'])||value.schema!==1||
    !exact(value.profiles,CAPABILITIES)||CAPABILITIES.some(k=>typeof value.profiles[k]!=='boolean')||
    !Array.isArray(value.enabledChecks)||value.enabledChecks.length>CHECKS.length||
    new Set(value.enabledChecks).size!==value.enabledChecks.length||value.enabledChecks.some(k=>!byId.has(k)))
  throw new Error('Invalid capability approval profile or check selection');
 return {schema:1,profiles:Object.fromEntries(CAPABILITIES.map(k=>[k,value.profiles[k]])),
  enabledChecks:CHECKS.filter(c=>value.enabledChecks.includes(c.id)).map(c=>c.id)};
}
function settings(cfg){
 if(own(cfg,'capabilityApprovals'))return validate(cfg.capabilityApprovals);
 return {schema:1,profiles:{read:false,edit:false,test:false,delegate:cfg?.agents?.some(a=>a.role==='ceo'&&a.ceoBrokerRoutineApprovals===true)===true},enabledChecks:[]};
}
// Pin on task acceptance; neither an active pane nor a queued task receives a later approval.
function plan(cfg){return own(cfg,'capabilityApprovals')?settings(cfg):null;}
function pinned(task){return own(task,'routineApprovalPlan')?validate(task.routineApprovalPlan):null;}
function routineFor(task,agent){
 const pin=pinned(task);
 if(!pin)return agent?.role==='ceo'&&agent.ceoBrokerRoutineApprovals===true;
 const [cap]=capabilitiesFor(agent);
 return pin.profiles[cap]===true;
}
function approvedChecks(task,agent){
 const pin=pinned(task);
 if(!pin||!task?.taskScope||task.taskScope.testing!==true||!agent||
    !capabilitiesFor(agent).includes('test')||!pin.profiles.test)return [];
 return pin.enabledChecks.map(id=>byId.get(id));
}
function allowsExactCheck(task,agent,argv){
 return Array.isArray(argv)&&approvedChecks(task,agent).some(check=>argv.length===check.argv.length&&argv.every((part,i)=>part===check.argv[i]));
}
function view(cfg,{revision=null,canChange=false}={}){
 const value=settings(cfg);
 return {revision:canChange?revision:null,canChange:canChange===true,profiles:value.profiles,
  checks:CHECKS.map(({id,label,command})=>({id,label,command,enabled:value.enabledChecks.includes(id)})),
  support:{read:'Approved file reads are permitted within the selected capability and task scope; native sensitive-file prompts remain.',
    edit:'An approved Edit agent may read, create and modify ordinary files inside an approved directory on supported runtimes. No external access or shell approval.',
    test:'Saved checks remain subject to native runtime approval; no automatic shell approval is granted yet.',
    delegate:'Automatically approve task-scoped coordination actions on supported runtimes; evidence-tracked tasks allow two eligible retries total before owner review.'}};
}
module.exports={DIRECTORY_FILE_POLICY,CHECKS,validate,settings,plan,pinned,routineFor,approvedChecks,allowsExactCheck,view};
