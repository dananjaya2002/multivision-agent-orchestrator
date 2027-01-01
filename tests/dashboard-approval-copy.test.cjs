'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
test('Workflow has one Routine switch and Settings exposes focused capability profiles and a reviewed exact-command catalog',()=>{
 const dashboard=name=>fs.readFileSync(path.join(__dirname,'../dashboard',name),'utf8');
 const markup=dashboard('index.html'),script=dashboard('app.js');
 // Bound the approval copy to its own container, not the previous Settings heading.
 const panel=markup.match(/<div id="ceo-broker-settings" hidden>([\s\S]*?)<p id="ceo-broker-status" role="status"><\/p>\s*<\/div>/)?.[1];
 assert.ok(panel);
 assert.match(markup,/<button[^>]*id="ceo-broker-summary"[^>]*role="switch"[^>]*aria-checked="false"/);
 assert.doesNotMatch(markup,/id="ceo-broker-standard"/);
 for(const capability of ['read','edit','test','delegate'])assert.match(panel,new RegExp('data-approval-profile="'+capability+'"'));
 assert.match(panel,/id="ceo-broker-toggle"[^>]*role="switch"/);
 assert.match(panel,/id="capability-check-catalog"/);
 assert.match(panel,/repository scripts in any approved project/);
 assert.match(panel,/Native approvals, task scope, file access and sandbox permissions remain unchanged/);
 assert.match(panel,/Routine permits up to two eligible retries per task/);
 assert.doesNotMatch(panel,/\bCodex\b/i);
 assert.match(script,/read\('\/api\/capability-approvals'/);
 assert.match(script,/Use Routine for future tasks across this installation\?/);
 assert.match(script,/Disable Routine for future tasks across this installation\?/);
 assert.match(script,/notify\(result\.enabled\?'Routine approvals enabled':'Standard prompts restored','success','Applies to new tasks only\.'\)/);
});
