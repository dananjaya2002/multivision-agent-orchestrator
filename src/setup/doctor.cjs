'use strict';
const fs=require('node:fs'), c=require('../common.cjs');
async function check({herdr=c.herdr,text=false}={}){
 const preflight=require('./preflight.cjs');
 // Interactive diagnostics use the same read-only checks as preflight. Keep
 // the existing machine-readable doctor response for automation consumers.
 if(text)return {...await preflight.check({herdr}),data:c.DATA_DIR};
 const cfg=require('./first-run.cjs').configOrUninitialized(c);
 if(!cfg)return {...await preflight.check({herdr}),data:c.DATA_DIR};
 const result={node:process.version,config:c.CONFIG_PATH,data:c.DATA_DIR,
  projects:cfg.projects.map(p=>({key:p.key,exists:fs.existsSync(p.path)})),
  models:cfg.agents.map(a=>({role:a.role,model:a.model,effort:a.effort})),maxSpecialists:cfg.maxActiveSpecialists};
 return {...result,...await preflight.inspectHerdr(herdr)};
}
module.exports={check};
