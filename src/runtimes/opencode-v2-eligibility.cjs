'use strict';
const {validManagedModel}=require('./opencode-model.cjs');
const profiles=require('../config/capability-policy.cjs');
function eligibleReadRoles(config){
 if((config.agents.find(a=>a.role==='ceo')?.harness||'codex')!=='codex')return [];
 return config.agents.filter(a=>a.harness==='opencode'&&validManagedModel(a.model)&&
  profiles.supportsLegacyLane(a)&&profiles.capabilitiesFor(a).includes('read')&&!Object.hasOwn(a,'permissionProfile')).map(a=>a.role);
}
function eligibleDirectoryEditor(config,role){const a=config.agents.find(x=>x.role===role);return config.agents.some(x=>x.role==='ceo'&&(x.harness||'codex')==='codex')&&profiles.supportsOpenCodeDirectoryEdit(a)&&validManagedModel(a.model);}
function eligibleEngineer(config){
 const a=config.agents.find(a=>a.role==='engineer');
 return config.agents.some(x=>x.role==='ceo'&&(x.harness||'codex')==='codex')&&
  a?.harness==='opencode'&&profiles.supportsLegacyLane(a)&&profiles.resolve(a)==='engineer'&&a.opencodeReviewed===true&&a.appsEnabled===false&&
  validManagedModel(a.model)&&!Object.hasOwn(a,'permissionProfile')&&
  !Object.values(a.mcpServers||{}).some(Boolean);
}
const VERSION='2.5.0';
module.exports={VERSION,eligibleReadRoles,eligibleEngineer,eligibleDirectoryEditor};
