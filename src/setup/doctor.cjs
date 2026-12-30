'use strict';
const fs=require('node:fs'), c=require('../common.cjs');
async function check({herdr=c.herdr,text=false,nodeVersion=process.version}={}){
 const preflight=require('./preflight.cjs');
 // Interactive diagnostics use the same read-only checks as preflight. Keep
 // the existing machine-readable doctor response for automation consumers.
 if(text)return {...await preflight.check({herdr,nodeVersion}),data:c.DATA_DIR};
 const cfg=require('./config-readiness.cjs').configOrUninitialized(c);
 if(!cfg)return {...await preflight.check({herdr,nodeVersion}),data:c.DATA_DIR};
 const result={node:nodeVersion,node_compatibility:require('./node-version-policy.cjs').assessNodeVersion(nodeVersion),config:c.CONFIG_PATH,data:c.DATA_DIR,
  projects:cfg.projects.map(p=>({key:p.key,exists:fs.existsSync(p.path)})),
  models:cfg.agents.map(a=>({role:a.role,model:a.model,effort:a.effort})),maxSpecialists:cfg.maxActiveSpecialists};
 return {...result,...await preflight.inspectHerdr(herdr)};
}
module.exports={check};
