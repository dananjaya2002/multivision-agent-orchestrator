'use strict';

const path=require('node:path');

const nextStep='Run multivision project init <project-key> from any terminal, then enter the full project folder path.';

function configOrUninitialized(c){
 try {return c.config();}
 catch(error){
  // Only the intentionally omitted built-in file is a first-run state.
  if(process.env.HSO_CONFIG||error.code!=='ENOENT'||error.path!==c.CONFIG_PATH||
     c.CONFIG_PATH!==path.join(c.ROOT,'organization.json'))throw error;
  return null;
 }
}

// The same guided setup is used by explicit init and the first launch.
async function runGuidedInit(args,{openingDashboard=false,c=require('../common.cjs'),
 guidedSetup=require('./guided-wizard.cjs').guidedSetup,
 prepareConfig=()=>require('./setup-lifecycle.cjs').prepareProjectlessDashboardConfig(),
 write=console.log}={}){
 // Help and read-only checks must not read or initialize configuration.
 const firstRun=args.length===0&&configOrUninitialized(c)===null;
 const result=await guidedSetup(args,{openingDashboard});
 if(!result?.completed)return false;
 if(firstRun&&!await prepareConfig())
  throw new Error('Setup configuration could not be verified. Run multivision init again.');
 write(openingDashboard?'Setup complete. Opening the dashboard.':'[Ready] Run multivision to open the dashboard.');
 return true;
}

async function prepareFirstLaunch({c=require('../common.cjs'),
 isOwnerTerminal=require('./dashboard-owner.cjs').isOwnerTerminal,
 runInit=options=>runGuidedInit([],{...options,c})}={}){
 if(configOrUninitialized(c)!==null){
  const policy=require('./node-version-policy.cjs').assessNodeVersion();
  if(policy.status!=='supported')console.warn('[!] '+policy.message);
  return true;
 }
 if(!isOwnerTerminal())throw new Error('First-time setup requires a regular interactive Windows terminal outside Herdr. Run multivision init.');
 return runInit({openingDashboard:true});
}

module.exports={configOrUninitialized,nextStep,runGuidedInit,prepareFirstLaunch};
