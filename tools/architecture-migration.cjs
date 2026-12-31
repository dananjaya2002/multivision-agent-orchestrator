'use strict';
// Migration gate only. It never writes checkpoints or replaces npm run architecture.
const fs=require('node:fs'),path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {spawnSync}=require('node:child_process');
const {snapshot,compare,loadGraph,dependencyDiagnostics}=require('./architecture-regression.cjs');

function evaluateMigration(graph,strictBaseline,initial,checkpoint){
 if(!initial||!isDeepStrictEqual(strictBaseline,initial.originalBaseline))
  throw new Error('Original strict baseline differs from the migration record');
 if(!checkpoint||!initial.revision||!initial.baselineSha256||
    checkpoint.originalRevision!==initial.revision||
    checkpoint.originalStrictBaselineSha256!==initial.baselineSha256)
  throw new Error('Migration checkpoint does not identify the original observation');
 const checkpointGrowth=compare(initial.observed,checkpoint.observed);
 if(checkpointGrowth.length)throw new Error('Migration checkpoint exceeds initial observation: '+checkpointGrowth.join('; '));
 const current=snapshot(graph);
 const {errors,warnings}=dependencyDiagnostics(graph);
 const initialGrowth=compare(initial.observed,current);
 const checkpointRegressions=compare(checkpoint.observed,current);
 const currentEdges=new Set(current.edges.map(e=>JSON.stringify(e)));
 return {
  current,
  removedFromCheckpoint:checkpoint.observed.edges.filter(e=>!currentEdges.has(JSON.stringify(e))),
  migrationErrors:[...new Set([...initialGrowth,...checkpointRegressions,...errors])],
  strictErrors:[...compare(strictBaseline,current),...errors],
  warnings
 };
}
function readAccepted(root,relative){
 // Use the last committed observation, never a candidate edit in the working tree.
 const result=spawnSync('git',['show','HEAD:'+relative],{cwd:root,encoding:'utf8',
  maxBuffer:5*1024*1024,windowsHide:true});
 if(result.error||result.status!==0)throw result.error||new Error('Cannot read accepted architecture record: '+relative);
 return JSON.parse(result.stdout);
}
function main(){
 const args=process.argv.slice(2);
 if(args.length>1||args.length===1&&args[0]!=='--json')throw new Error('Usage: node tools/architecture-migration.cjs [--json]');
 const root=path.resolve(__dirname,'..');
 const read=relative=>JSON.parse(fs.readFileSync(path.join(root,relative),'utf8'));
 const graph=loadGraph(root);
 const result=evaluateMigration(graph,read('.architecture-cycles.json'),
  readAccepted(root,'docs/development/architecture-baseline-1.1.0.json'),
  readAccepted(root,'docs/development/architecture-checkpoint.json'));
 if(args[0]==='--json')console.log(JSON.stringify(result,null,2));
 else {
  for(const warning of result.warnings)console.warn(warning);
  const status=result.migrationErrors.length?'failed':'passed';
  console.log('Migration no-growth check '+status+' (not a release gate): '+result.current.edges.length+
   ' circular edges; '+result.removedFromCheckpoint.length+' removed since accepted checkpoint.');
  console.log('Strict architecture check '+(result.strictErrors.length?'FAILED: '+result.strictErrors.length+' diagnostics remain. Run npm run architecture.':'passed.')+
   ' Component sizes: '+(result.current.components.map(c=>c.length).join(', ')||'none')+'.');
  if(result.migrationErrors.length)console.error(result.migrationErrors.join('\n'));
 }
 if(result.migrationErrors.length)process.exitCode=1;
}
if(require.main===module){try{main();}catch(error){console.error(error.message);process.exitCode=1;}}
module.exports={evaluateMigration,readAccepted};
