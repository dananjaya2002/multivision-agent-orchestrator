'use strict';
// Preserve the existing construction interface for setup and internal consumers.
const {createOrganizationReader}=require('./organization-reader.cjs');
function createOrganizationConfig(configPath){
 return createOrganizationReader(configPath,id=>require('../agent-adapters.cjs').resolve(id));
}
module.exports={createOrganizationConfig};
