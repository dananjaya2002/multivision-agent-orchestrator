'use strict';
function validManagedModel(model){
  return typeof model==='string'&&model.length<=200&&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9_.:-]+)*$/.test(model)&&
    !/^(?:constructor|prototype)\//i.test(model);
}
module.exports={validManagedModel};
