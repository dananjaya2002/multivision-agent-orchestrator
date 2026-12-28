'use strict';
const MIN_IDLE_MINUTES=1,MAX_IDLE_MINUTES=1440,DEFAULT_IDLE_MINUTES=30;
function validateMinutes(value){
 if(!Number.isInteger(value)||value<MIN_IDLE_MINUTES||value>MAX_IDLE_MINUTES)
  throw new Error('Idle cleanup time must be a whole number from '+MIN_IDLE_MINUTES+' to '+MAX_IDLE_MINUTES+' minutes.');
 return value;
}
function configuredMinutes(config){
 const value=Object.hasOwn(config,'idleWorkerMinutes')?config.idleWorkerMinutes:DEFAULT_IDLE_MINUTES;
 // Preserve existing positive custom values; new dashboard edits use the bounded range.
 if(!Number.isSafeInteger(value)||value<MIN_IDLE_MINUTES)throw new Error('Invalid idleWorkerMinutes');
 return value;
}
module.exports={MIN_IDLE_MINUTES,MAX_IDLE_MINUTES,DEFAULT_IDLE_MINUTES,validateMinutes,configuredMinutes};
