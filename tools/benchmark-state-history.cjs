'use strict';
// Synthetic-only storage and history benchmark; no live application data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{performance}=require('node:perf_hooks');
const temp=fs.realpathSync(os.tmpdir()),root=fs.realpathSync(fs.mkdtempSync(path.join(temp,'mv-state-bench-')));
if(path.dirname(root)!==temp||!path.basename(root).startsWith('mv-state-bench-'))throw Error('Unexpected fixture root');
process.env.HSO_DATA_DIR=root;process.env.HSO_TEST_MODE='1';
const source=path.resolve(__dirname,'..'),c=require(path.join(source,'src/common.cjs')),history=require(path.join(source,'src/tasks/task-history.cjs'));
const owner=c.localOwnerId(),projects=[{key:'bench',label:'Benchmark',path:root}],rename=fs.renameSync;
const percentile=(rows,p)=>+rows.slice().sort((a,b)=>a-b)[Math.min(rows.length-1,Math.ceil(rows.length*p)-1)].toFixed(2);
const metric=rows=>({p50:percentile(rows,.5),p95:percentile(rows,.95)});
async function measure(n){
 const sessions={},taskIndex={};
 for(let i=0;i<n;i++){
  const sid='benchmark_session_'+Math.floor(i/20),id=(i+1).toString(16).padStart(10,'0'),createdAt=new Date(1700000000000+i*1000).toISOString();
  const s=sessions[sid]??={id:sid,tag:c.sessionTag(sid),status:'closed',ownerId:owner,workers:{},ceo:null,runnerPid:null,tasks:[]};
  s.tasks.push({id,ownerId:owner,projectKey:'bench',projectIdentity:{path:root},goal:'Synthetic task for storage and dashboard timing',state:'completed',mode:'read_only',allowFileEdits:false,background:true,createdAt,startedAt:createdAt,settledAt:createdAt,milestoneSchema:1,specialists:[],reportPath:null});taskIndex[id]={sessionId:sid,ownerId:owner};
 }
 await c.withState(st=>{st.sessions=sessions;st.taskIndex=taskIndex;delete st.benchmarkCounter;});
 let count=0;fs.renameSync=(src,dst)=>{if(dst===c.STATE_PATH)count++;return rename(src,dst);};
 const noop=[],mutation=[],dashboard=[],projection=[];const beforeNoop=fs.readFileSync(c.STATE_PATH),snapshot=c.readState();const cpu0=process.cpuUsage();
 try{
  for(let i=0;i<20;i++){
   let start=performance.now();await c.withState(()=>{});noop.push(performance.now()-start);
   start=performance.now();const result=history.dashboardLocalList(c.readState(),projects,{archived:false});dashboard.push(performance.now()-start);if(result.total!==n||result.tasks.length!==Math.min(n,100))throw Error('Wrong synthetic history');
   start=performance.now();const view=history.dashboardLocalList(snapshot,projects,{archived:false});projection.push(performance.now()-start);if(JSON.stringify(view)!==JSON.stringify(result))throw Error('Projection differs from disk snapshot');
  }
  const noopWrites=count,noopBytesIdentical=beforeNoop.equals(fs.readFileSync(c.STATE_PATH));for(let i=0;i<20;i++){const start=performance.now();await c.withState(st=>{st.benchmarkCounter=(st.benchmarkCounter||0)+1;});mutation.push(performance.now()-start);}
  const cpu=process.cpuUsage(cpu0);return {tasks:n,stateBytes:fs.statSync(c.STATE_PATH).size,noopMs:metric(noop),dashboardReadMs:metric(dashboard),dashboardProjectionMs:metric(projection),mutationMs:metric(mutation),noopBytesIdentical,noopWrites,mutationWrites:count-noopWrites,cpuMs:Math.round((cpu.user+cpu.system)/1000),rssMiB:Math.round(process.memoryUsage().rss/1048576)};
 }finally{fs.renameSync=rename;}
}
(async()=>{try{for(const n of [50,500,2000])console.log(JSON.stringify(await measure(n)));}finally{fs.renameSync=rename;if(path.dirname(root)===temp&&path.basename(root).startsWith('mv-state-bench-'))fs.rmSync(root,{recursive:true,force:true});}})().catch(e=>{console.error(e.message);process.exitCode=1;});
