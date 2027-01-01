'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createRemovalPreparation}=require('../src/setup/removal-preparation.cjs');
const {sessionTag}=require('../src/session-identity.cjs');
const owner='a'.repeat(64),sid='fixture-owner-session',tag=sessionTag(sid);
const processRow=(pid=45678,reason='package_path_match')=>({pid,reason});
const dashboard={id:'fixture-enrolled',pid:45678,mode:'overview',revision:'approved',pin:'original',processStamp:'45678:638123456789012345'};
const team={team:tag,action:'release',proof:'reviewed-team'};
function fixture({state={sessions:{}},rows=[],eligible=[],teamEligible=[]}={}){
 const calls=[],lines=[],live=new Set(rows.map(r=>r.pid)),f={state,rows,live,currentOwner:owner,endpoint:true};
 let clock=0;
 const options={root:'fixture-root',owner,ownerId:()=>f.currentOwner,readState:()=>structuredClone(f.state),
  runnerActive:pid=>live.has(pid),processInventory:async()=>structuredClone(f.rows),
  control:{
   review:observed=>({eligible:eligible.filter(d=>observed.some(r=>r.pid===d.pid&&r.reason==='package_path_match')),
    blocked:observed.filter(r=>!eligible.some(d=>d.pid===r.pid&&r.reason==='package_path_match'))}),
   request:(proof,observed)=>{calls.push(['dashboard',proof,observed]);f.rows=f.rows.filter(r=>r.pid!==proof.pid);live.delete(proof.pid);return true;}
  },
  reviewTeams:async(own,tags,verify)=>{assert.equal(own,owner);calls.push(['review',tags]);verify(f.state);
   return {eligible:teamEligible.filter(t=>tags.includes(t.team)),blocked:tags.filter(tag=>!teamEligible.some(t=>t.team===tag)).map(team=>({team,reason:'unverified'}))};},
  applyTeams:async(own,plans,verify)=>{assert.equal(own,owner);verify(f.state);calls.push(['team',plans]);
   f.state.sessions[sid].ceo.phase='exited';f.state.sessions[sid].status='closed';
   return [{team:plans[0].team,state:'closed'}];},
  verifyEndpoint:async()=>{calls.push('endpoint read');if(!f.endpoint)throw Error('not running');},
  now:()=>clock,sleep:async ms=>{clock+=ms;},waitMs:800
 };
 const offer=(ask=async()=>{calls.push('asked');return 'y';})=>createRemovalPreparation(options).offer({ask,write:line=>lines.push(line)});
 return {...f,model:f,options,offer,calls,lines};
}
const idleRecord=(own=owner)=>({id:sid,tag,ownerId:own,status:'ending',tasks:[{id:'aaaaaaaaaa',state:'failed'}],ceo:{phase:'ready'},workers:{}});

test('owner-reviewed exact idle team and enrolled dashboard close only after consent and preserve unknown processes',async()=>{
 const f=fixture({state:{sessions:{[sid]:idleRecord()}},rows:[processRow(),processRow(45679)],eligible:[dashboard],teamEligible:[team]});
 assert.equal(await f.offer(async()=>{assert.ok(!f.calls.some(c=>Array.isArray(c)&&['team','dashboard'].includes(c[0])));return 'y';}),'attempted');
 assert.deepEqual(f.calls.filter(c=>Array.isArray(c)&&c[0]==='team'),[['team',[team]]]);
 const effects=f.calls.filter(c=>Array.isArray(c)&&c[0]==='dashboard');
 assert.equal(effects.length,1);assert.deepEqual(effects[0][1],dashboard);
 assert.ok(f.model.rows.some(r=>r.pid===45679));
 assert.match(f.lines.join('\n'),/45679: unverified dashboard or MCP process/);
 assert.match(f.lines.join('\n'),/exit verified/);
 assert.match(f.lines.join('\n'),/Dashboard PID 45678 exited/);
});

test('declining verified preparation sends neither team nor dashboard effects',async()=>{
 const f=fixture({state:{sessions:{[sid]:idleRecord()}},rows:[processRow()],eligible:[dashboard],teamEligible:[team]});
 assert.equal(await f.offer(async()=>''),'cancelled');
 assert.ok(!f.calls.some(c=>Array.isArray(c)&&['team','dashboard'].includes(c[0])));
 assert.equal(f.model.live.has(dashboard.pid),true);
});

test('active, malformed, pending owner, and compatibility reservations never reach a close prompt',async()=>{
 const records=[
  {...idleRecord(),tasks:[{state:'running'}]},
  {...idleRecord(),tasks:[{state:'awaiting_owner_approval'}]},
  {...idleRecord(),tasks:[{state:'failed',lifecycleRequest:{action:'release'}}]},
  {...idleRecord(),tasks:[{state:'malformed'}]},
  {...idleRecord(),runnerPid:-1},
  {...idleRecord(),tasks:[{state:'needs_attention',ceoDispatchAttempt:{state:'pending'}}]},
  {...idleRecord(),tasks:[{state:'incomplete',resumePending:true}]},
  {...idleRecord(),tasks:[{state:'failed',ceoStatus:'blocked'}]}
 ];
 for(const record of records){
  const f=fixture({state:{sessions:{[sid]:record}},rows:[processRow()],eligible:[dashboard],teamEligible:[team]});
  await assert.rejects(f.offer(async()=>assert.fail('must not prompt')),/active|verified/i);
  assert.deepEqual(f.calls,[]);
 }
 const active=fixture({state:{sessions:{},dashboardCompatibilityBatches:[{status:'running',cleanup:'pending'}]},rows:[processRow()],eligible:[dashboard]});
 await assert.rejects(active.offer(async()=>assert.fail('must not prompt')),/compatibility/);
 assert.deepEqual(active.calls,[]);
});

test('foreign teams, unavailable local Herdr and unknown package rows stay manual; no restart or exit assumption',async()=>{
 for(const foreign of [true,false]){
  const f=fixture({state:{sessions:{[sid]:idleRecord(foreign?'b'.repeat(64):owner)}},rows:[processRow(45679,'command_line_unavailable')]});
  f.model.endpoint=false;
  assert.equal(await f.offer(async()=>assert.fail('must not prompt when no safe resource')),'not_available');
  assert.ok(!f.calls.some(c=>Array.isArray(c)));
  assert.match(f.lines.join('\n'),/manually/);
  assert.equal(f.calls.includes('endpoint read'),!foreign);
 }
});

test('changed state, owner or package rows invalidate reviewed plan before any close effect',async()=>{
 const mutations=[
  f=>{f.model.rows.push(processRow(45679));},
  f=>{f.model.currentOwner='b'.repeat(64);},
  f=>{f.model.state.sessions[sid].tasks.push({state:'queued'});}
 ];
 for(const mutate of mutations){
  const f=fixture({state:{sessions:{[sid]:idleRecord()}},rows:[processRow()],eligible:[dashboard],teamEligible:[team]});
  await assert.rejects(f.offer(async()=>{mutate(f);return 'yes';}),/changed|active/i);
  assert.ok(!f.calls.some(c=>Array.isArray(c)&&['team','dashboard'].includes(c[0])));
 }
});

test('a requested dashboard close is never retried and requires PID absence and available process inventory',async()=>{
 for(const mode of ['reused-pid','unavailable','timeout','unknown-commandline']){
  const f=fixture({rows:[processRow()],eligible:[dashboard]});
  let requests=0;
  f.options.control.request=()=>{requests++;
   if(mode==='reused-pid')f.model.rows=[];
   if(mode==='unavailable')f.options.processInventory=undefined;
   if(mode==='unknown-commandline')f.model.rows=[processRow(dashboard.pid,'command_line_unavailable')];
   return true;
  };
  // A fixture error after signal represents an unavailable fresh OS inventory.
  const read=f.options.processInventory;
  f.options.processInventory=async()=>{
   if(mode==='unavailable'&&requests)throw Error('inventory unavailable');
   return read();
  };
  await assert.rejects(f.offer(),/unverified|not verified|could not be verified|unavailable/i);
  assert.equal(requests,1);
 }
});

test('a retained team after the reviewed attempt prevents any subsequent dashboard close',async()=>{
 const f=fixture({state:{sessions:{[sid]:idleRecord()}},rows:[processRow()],eligible:[dashboard],teamEligible:[team]});
 let attempts=0;
 f.options.applyTeams=async()=>{attempts++;return [{team:tag,state:'awaiting-exit'}];};
 await assert.rejects(f.offer(),/closure was not verified/);
 assert.equal(attempts,1);
 assert.ok(!f.calls.some(c=>Array.isArray(c)&&c[0]==='dashboard'));
});

