'use strict';
const path=require('node:path');
const {runCommand}=require('../process-command.cjs');
// Pin an endpoint only for a scoped submission, using Herdr's own status probe.
async function taskEnvironment(config,{env=process.env,run=runCommand,requireBroker=false}={}){
 if((!requireBroker&&!config.agents.some(a=>a.role==='ceo'&&(a.ceoBrokerMcp===true||a.ceoBrokerRoutineApprovals===true)))||env.HERDR_SESSION||env.HERDR_SOCKET_PATH)return {};
 const probe=async environment=>{
  const mock=environment.HSO_TEST_MODE==='1'&&environment.HSO_MOCK_HERDR;
  const args=['status','server','--json'];
  const status=JSON.parse(await run(mock?process.execPath:environment.HSO_HERDR_BIN||'herdr',mock?[mock,...args]:args,
   {env:environment,timeoutMs:2500}));
  const socket=status?.socket;
  const local=typeof socket==='string'&&socket.length<=1024&&path.isAbsolute(socket)&&
   !/[\x00-\x1f]/.test(socket)&&(process.platform!=='win32'||/^[a-zA-Z]:[\\/]/.test(socket));
  if(!local||status.status!=='running'||status.running!==true||status.compatible!==true||
     status.endpoint_compatible!==true||status.restart_needed===true)throw new Error('Unverified Herdr endpoint');
  return socket;
 };
 try{
  const socket=await probe(env);
  const pinned={HERDR_SOCKET_PATH:socket};
  if(await probe({...env,...pinned})!==socket)throw new Error('Herdr endpoint changed');
  return pinned;
 }catch{
  throw Object.assign(new Error('Could not confirm a reachable local Herdr server. Open Herdr and try again; no task was submitted.'),
   {code:'HSO_DASHBOARD_HERDR_UNAVAILABLE'});
 }
}
module.exports={taskEnvironment};
