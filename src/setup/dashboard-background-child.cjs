'use strict';
const key=process.argv[2];
// A standalone invocation or an environment flag alone cannot admit an owner.
if(!process.connected||process.argv.length!==3||!/^[a-f0-9]{64}$/.test(key||'')){
 process.exitCode=1;
}else{
 const timeout=setTimeout(()=>{if(process.connected)process.disconnect();process.exitCode=1;},15000);
 process.once('message',async message=>{
  clearTimeout(timeout);
  try{
   if(!message||typeof message.nonce!=='string'||!/^[a-f0-9]{64}$/.test(message.nonce))throw Error('Invalid launch');
   const options=await require('./dashboard-background-owner.cjs').accept(key,message.nonce);
   require('../../dashboard/server.cjs').startDashboard(options);
  }catch{
   if(process.connected)process.disconnect();
   process.exitCode=1;
  }
 });
}
