'use strict';
// Ephemeral in-process binding. Only the trusted reviewed parallel-intent
// transaction issues it; task/CLI/MCP fields cannot serialize a grant.
const {isDeepStrictEqual}=require('node:util'),grants=new WeakMap();
const fail=()=>{throw Error('Reviewed parallel-read assignment grant is missing, changed or consumed');};
function snapshot(t,role,id,checkpoint,pending,now){
 const l=t?.workflow?.ledger,p=l?.plan;
 if(p?.schema!==2||p.executionPolicy?.mode!=='parallel-read-only'||!Array.isArray(l.events)||!Array.isArray(pending)||typeof checkpoint?.fingerprint!=='string')fail();
 return {task:t,role,id,checkpoint:checkpoint.fingerprint,plan:p.fingerprint,revision:l.events.length,last:l.events.at(-1)?.fingerprint,pending:[...pending].sort(),now};
}
function issue(t,role,id,checkpoint,pending,now){
 const binding=snapshot(t,role,id,checkpoint,pending,now),token=Object.freeze({});
 grants.set(token,binding);return token;
}
function consume(token,t,role,id,checkpoint,pending,now){
 const saved=grants.get(token);grants.delete(token);
 const present=snapshot(t,role,id,checkpoint,pending,now);
 if(!saved||saved.task!==present.task||!isDeepStrictEqual({...saved,task:null},{...present,task:null}))fail();
}
module.exports={issue,consume};
