'use strict';

const {configOrUninitialized,nextStep}=require('./config-readiness.cjs');

// The same guided setup is used by explicit init and the first launch.
async function runGuidedInit(args,{openingDashboard=false,c=require('../common.cjs'),
 guidedSetup=require('./guided-wizard.cjs').guidedSetup,
 prepareConfig=options=>require('./setup-lifecycle.cjs').prepareProjectlessDashboardConfig(options),
 write=console.log}={}){
 // Help and read-only checks must not read or initialize configuration.
 const firstRun=args.length===0&&configOrUninitialized(c)===null;
 const result=await guidedSetup(args,{openingDashboard,reviewApprovalDefault:firstRun});
 if(!result?.completed)return false;
 if(firstRun&&!await prepareConfig({routineCoordination:result.routineCoordination}))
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
