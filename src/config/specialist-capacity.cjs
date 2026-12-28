'use strict';
const MIN_SPECIALISTS=1,MAX_SPECIALISTS=8,DEFAULT_SPECIALISTS=2;
function validateLimit(value){
 if(!Number.isInteger(value)||value<MIN_SPECIALISTS||value>MAX_SPECIALISTS)
  throw new Error('Maximum active specialists must be a whole number from '+MIN_SPECIALISTS+' to '+MAX_SPECIALISTS+'.');
 return value;
}
function configuredLimit(config){
 return validateLimit(Object.hasOwn(config,'maxActiveSpecialists')?config.maxActiveSpecialists:DEFAULT_SPECIALISTS);
}
module.exports={MIN_SPECIALISTS,MAX_SPECIALISTS,DEFAULT_SPECIALISTS,validateLimit,configuredLimit};
