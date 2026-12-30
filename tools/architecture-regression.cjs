'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

// Compute SCCs from directed graph identities, independent of reported cycle paths.
function snapshot(graph){
 if(!Array.isArray(graph.modules))throw new Error('Invalid Dependency Cruiser graph');
 const adj=new Map(graph.modules.map(m=>[m.source,m.dependencies.map(d=>d.resolved)]));
 const reachable=start=>{
  const found=new Set([start]),queue=[start];
  while(queue.length)for(const next of adj.get(queue.pop())||[])if(adj.has(next)&&!found.has(next)){found.add(next);queue.push(next);}
  return found;
 };
 const reach=new Map([...adj.keys()].map(k=>[k,reachable(k)])),seen=new Set(),components=[];
 for(const node of adj.keys()){
  if(seen.has(node))continue;
  const members=[...reach.get(node)].filter(n=>reach.get(n).has(node)).sort();
  for(const n of members)seen.add(n);
  if(members.length>1||(adj.get(node)||[]).includes(node))components.push(members);
 }
 components.sort((a,b)=>a[0].localeCompare(b[0]));
 const edges=[];
 for(const members of components){
  const set=new Set(members);
  for(const from of members)for(const to of adj.get(from))if(set.has(to))edges.push([from,to]);
 }
 edges.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1]));
 return {edges,components};
}
function compare(baseline,current){
 if(!Array.isArray(baseline.edges)||!Array.isArray(baseline.components))throw new Error('Invalid architecture baseline');
 const known=new Set(baseline.edges.map(e=>JSON.stringify(e))),errors=[];
 for(const edge of current.edges)if(!known.has(JSON.stringify(edge)))errors.push('New circular edge: '+edge.join(' -> '));
 for(const component of current.components){
  if(!baseline.components.some(old=>component.every(node=>old.includes(node))))errors.push('New or expanded cyclic component: '+component.join(', '));
 }
 return errors;
}
function loadGraph(root=path.resolve(__dirname,'..')){
 const cli=path.join(root,'node_modules','dependency-cruiser','bin','dependency-cruiser.mjs');
 const run=spawnSync(process.execPath,[cli,'--output-type','json','src','dashboard','windows'],{cwd:root,encoding:'utf8',maxBuffer:20*1024*1024});
 if(run.error||![0,1].includes(run.status))throw run.error||new Error(run.stderr||'Dependency Cruiser failed');
 const graph=JSON.parse(run.stdout);
 if(!graph.summary||!Array.isArray(graph.summary.violations))throw new Error('Missing Dependency Cruiser diagnostics');
 return graph;
}
function dependencyDiagnostics(graph){
 if(!graph.summary||!Array.isArray(graph.summary.violations))throw new Error('Missing Dependency Cruiser diagnostics');
 const errors=[],warnings=[];
 for(const v of graph.summary.violations){
  if(v.rule.name==='no-new-cycles')continue;
  const message=`${v.rule.severity} ${v.rule.name}: ${v.from} -> ${v.to}`;
  (v.rule.severity==='error'?errors:warnings).push(message);
 }
 return {errors,warnings};
}
function main(){
 const root=path.resolve(__dirname,'..');
 const graph=loadGraph(root);
 const baseline=JSON.parse(fs.readFileSync(path.join(root,'.architecture-cycles.json'),'utf8'));
 const {errors,warnings}=dependencyDiagnostics(graph);
 const failures=[...compare(baseline,snapshot(graph)),...errors];
 for(const warning of warnings)console.warn(warning);
 if(failures.length){console.error(failures.join('\n'));process.exitCode=1;}
 else console.log(`Architecture check passed: ${graph.modules.length} modules, ${graph.modules.reduce((n,m)=>n+m.dependencies.length,0)} dependencies; ${snapshot(graph).edges.length} circular edges within baseline.`);
}
if(require.main===module){try{main();}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={snapshot,compare,loadGraph,dependencyDiagnostics};
