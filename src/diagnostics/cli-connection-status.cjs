'use strict';
// The terminal summaries never submit a task or run a model. Historical
// compatibility evidence is intentionally not a current eligibility check.
const {singleLine}=require('../setup/preflight-output.cjs');
const runtimeName=id=>({codex:'Codex',opencode:'OpenCode',copilot:'Copilot'})[id]||'Unknown';
const {localOwnerId}=require('../local-owner-id.cjs');
const {readState}=require('../state-repository.cjs');
const ids=new Set(['codex','opencode','copilot']);
const verdicts=new Set(['passed','failed','blocked','unavailable','not-run','running','completed','finished','incomplete','cancelled','pending','retained','verified']);
const verdict=value=>verdicts.has(value)?value:'unknown';
const named=(value,max=200)=>typeof value==='string'&&value.length<=max?singleLine(value):'unverified';
const roleTestsScope='recorded_not_reverified';
function connectionSummary(snapshot){
 return {scope:'basic_discovery',herdrDetected:!!snapshot.herdr,herdrReachable:Number.isSafeInteger(snapshot.agents)&&snapshot.agents>=0,
  providers:(Array.isArray(snapshot.providers)?snapshot.providers:[]).filter(p=>ids.has(p?.id)).map(p=>({
   id:p.id,detected:p.detected===true,version:typeof p.version==='string'?named(p.version):null,
   integration:['current','outdated','not installed'].includes(p.integration)?p.integration:'unknown',
   supported:p.supported===true
  }))};
}
function roleSummary(state,owner){
 const rows=name=>Array.isArray(state?.[name])?state[name].filter(r=>r?.ownerId===owner).slice(-100):[];
 const batches=rows('dashboardCompatibilityBatches').filter(r=>r.contract==='model-compatibility-batch-v1'&&ids.has(r.selection?.runtime)&&/^[a-f0-9]{10}$/.test(r.batchId||'')).map(r=>({
  batchId:r.batchId,runtime:r.selection.runtime,model:named(r.selection.model),status:verdict(r.status),cleanup:verdict(r.cleanup),
  stages:Object.fromEntries(['read','edit','test','delegate'].filter(k=>r.stages?.[k]).map(k=>[k,verdict(r.stages[k].status)]))
 }));
 const capabilities=rows('dashboardCapabilityChecks').filter(r=>ids.has(r.runtime)&&['read','edit','test','delegate'].includes(r.capability)).map(r=>({
  runtime:r.runtime,model:named(r.model),capability:r.capability,result:verdict(r.latest?.result),finishedAt:typeof r.latest?.finishedAt==='string'?named(r.latest.finishedAt,40):null
 }));
 const direct=rows('dashboardDirectRoleTests').filter(r=>ids.has(r.runtime??'opencode')).map(r=>({
  runtime:r.runtime??'opencode',model:named(r.model),role:named(r.role,64),result:verdict(r.result),finishedAt:typeof r.finishedAt==='string'?named(r.finishedAt,40):null
 }));
 return {scope:roleTestsScope,batches,capabilities,direct};
}
function textConnections(report){
 return ['MultiVision connection status','Basic discovery only; no AI model or capability test is run.',
  'Herdr: '+(report.herdrDetected?'found':'not found')+' | '+(report.herdrReachable?'reachable':'unreachable or unverified'),
  ...report.providers.map(p=>'  '+runtimeName(p.id)+': '+(p.detected?'detected':'not detected')+(p.version?' ('+p.version+')':'')+' | integration: '+p.integration),
  'Capability verification not run. Open multivision connections for model discovery and review.'].join('\n');
}
function textRoles(report){
 const lines=['MultiVision role compatibility status','Saved diagnostic results only; current model/runtime compatibility has not been reverified.'];
 for(const batch of report.batches)lines.push('  '+runtimeName(batch.runtime)+' / '+batch.model+' / '+batch.batchId+': '+batch.status+' | cleanup: '+batch.cleanup,
  ...Object.entries(batch.stages).map(([k,v])=>'    '+k+': '+v));
 for(const c of report.capabilities)lines.push('  '+runtimeName(c.runtime)+' / '+c.model+' / '+c.capability+': '+c.result);
 for(const d of report.direct)lines.push('  '+runtimeName(d.runtime)+' / '+d.model+' / '+d.role+': '+d.result);
 if(!report.batches.length&&!report.capabilities.length&&!report.direct.length)lines.push('  No recorded compatibility tests.');
 lines.push('Open multivision role-tests to review or run an isolated test.');
 return lines.join('\n');
}
async function run(group,args,{stdout=process.stdout,env=process.env,
 inspect=()=>require('../setup/guided-wizard.cjs').inspect(),read=readState,owner=localOwnerId}={}){
 const usage='Usage: multivision '+group+' --status [--json]';
 if(args.length===2&&args[0]==='--status'&&args[1]==='--help'){stdout.write(usage+'\n');return 0;}
 if(!['connections','role-tests'].includes(group)||args[0]!=='--status'||args.length>2||args.length===2&&args[1]!=='--json')throw Error(usage);
 if(['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'].some(k=>env[k]))throw Error('Use a local owner terminal outside Herdr.');
 const result=group==='connections'?connectionSummary(await inspect()):roleSummary(read(),owner());
 stdout.write((args[1]==='--json'?JSON.stringify(result):group==='connections'?textConnections(result):textRoles(result))+'\n');return 0;
}
module.exports={run};
