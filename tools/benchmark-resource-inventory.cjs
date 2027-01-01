'use strict';
// Pure synthetic roster comparison; no user state, runtime calls, or persistent cache.
const {execFileSync}=require('node:child_process'),Module=require('node:module'),path=require('node:path'),{performance}=require('node:perf_hooks'),crypto=require('node:crypto');
const rev=process.argv[2];if(!/^[a-f0-9]{40}$/.test(rev||''))throw Error('Exact local baseline commit required');
const root=path.resolve(__dirname,'..'),filename=path.join(root,'dashboard/resource-inventory.cjs');
const source=execFileSync('git',['show',rev+':dashboard/resource-inventory.cjs'],{cwd:root,encoding:'utf8'}),baseline=new Module(filename,module);baseline.filename=filename;baseline.paths=Module._nodeModulePaths(path.dirname(filename));baseline._compile(source,filename);
const candidate=require(filename),now=()=> '2027-01-01T00:25:00.000Z',hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(n,isDefault){
 const sessions={},agents=[],workspaces=[];
 for(let i=0;i<n;i++){
  const id='foreign-'+i,w='w'+i,pane=w+':p1',name='foreign-name-'+i,terminal='foreign-terminal-'+i;
  sessions[id]={id,ownerId:'foreign',workers:{},ceo:{role:'ceo',phase:'ready',name,allocationTerminalId:terminal,workspaceId:w,paneId:pane}};
  workspaces.push({id:w,label:'Synthetic '+i,paneCount:1});agents.push({workspaceId:w,pane,runtime:'codex',status:'idle',nativeName:i%4===0?name:'native-'+i,terminal:i%4<2?terminal:'native-terminal-'+i});
 }
 return {state:{sessions},native:{invalid:0,sessions:[{name:isDefault?'default':'named',default:isDefault,running:true,managedDefault:isDefault,inspection:'verified',workspaceInspection:'verified',agentInspection:'verified',agents,workspaces}]}};
}
for(const n of [100,500,2000])for(const isDefault of [false,true]){
 const {state,native}=fixture(n,isDefault),times=[[],[]],before=hash(state);let digest;
 for(let i=0;i<17;i++){
  const outputs=[];
  for(const j of i%2?[1,0]:[0,1]){
   const t=performance.now(),v=(j?candidate:baseline.exports).projectResourceInventory(state,'owner',native,{now}),ms=performance.now()-t;outputs[j]=hash(v);if(i>=3)times[j].push(ms);
  }
  if(outputs[0]!==outputs[1]||digest&&digest!==outputs[0])throw Error('Output changed');digest=outputs[0];
 }
 if(hash(state)!==before)throw Error('Fixture mutated');
 const metric=a=>{a.sort((x,y)=>x-y);return {medianMs:+a[6].toFixed(3),p95Ms:+a[13].toFixed(3)}};
 console.log(JSON.stringify({n,endpoint:isDefault?'default':'named',baseline:metric(times[0]),candidate:metric(times[1]),digest}));
}