'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {DATA_DIR}=require('../data-paths.cjs');
function latest(){try{return JSON.parse(fs.readFileSync(path.join(DATA_DIR,'cleanup-latest.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return {outcome:'never_run'};if(e instanceof SyntaxError)return {outcome:'diagnostic_corrupt'};throw e;}}
function record(result){
 fs.mkdirSync(DATA_DIR,{recursive:true});
 const previous=latest();
 const file=path.join(DATA_DIR,'cleanup.jsonl');
 if(result.outcome!=='no_work'||previous.outcome!=='no_work'){
  if(fs.existsSync(file)&&fs.statSync(file).size>262144)fs.renameSync(file,file+'.1');
  fs.appendFileSync(file,JSON.stringify(result)+'\n');
 }
 const temp=path.join(DATA_DIR,`cleanup-${process.pid}.tmp`);
 fs.writeFileSync(temp,JSON.stringify(result,null,2));
 fs.renameSync(temp,path.join(DATA_DIR,'cleanup-latest.json'));
}
module.exports={record,latest};
