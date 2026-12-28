'use strict';
const c=require('../common.cjs');
function roleTitle(role){return {ceo:'CEO',engineer:'Engineer',qa:'QA',cto:'CTO',security:'Security',devops:'DevOps'}[role]||role;}
async function labelAgent(rec,projectKey){
 const label=rec.displayName||roleTitle(rec.role),title=`${label} | ${projectKey}`;
 await c.herdr(['pane','rename',rec.paneId,title],{allowEmpty:true});
 await c.herdr(['pane','report-metadata',rec.paneId,'--source','hso:roles','--agent',require('../agent-adapters.cjs').forRecord(rec).herdrKind,'--title',title,'--display-agent',label],{allowEmpty:true});
}
module.exports={roleTitle,labelAgent};
