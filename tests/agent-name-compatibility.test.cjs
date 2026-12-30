'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {agentName}=require('../src/runner.cjs');
test('native agent name preserves every legacy suffix and exact custom-role spelling',()=>{
 const session=Object.freeze({tag:'0123456789',id:'not-used-for-name'});
 const expected={ceo:'hso0123456789c',engineer:'hso0123456789e',qa:'hso0123456789q',security:'hso0123456789s',devops:'hso0123456789d',cto:'hso0123456789t',notetaker:'hso012345678972a71bd449cb','note-taker':'hso012345678994650970d58d','backend-engineer':'hso0123456789a22fe6968431','ui-ux-engineer':'hso01234567897c058bd702af',reviewer:'hso01234567892d70999ae180',CEO:'hso012345678957f0df0e3d01'};
 for(const [role,name] of Object.entries(expected))assert.equal(agentName(session,role),name,role);
 assert.equal(agentName({tag:'abcdef0123'},'reviewer'),'hsoabcdef01232d70999ae180');
 assert.equal(new Set(Object.values(expected)).size,Object.keys(expected).length);
});

test('native naming is available without runner, manager, filesystem or runtime modules',()=>{
 const {execFileSync}=require('node:child_process');
 const script="const assert=require('node:assert/strict');const I=require('./src/session-identity.cjs');assert.equal(I.sessionTag('fixture-session-0123'),'23e84b0654');assert.equal(I.agentName({tag:'23e84b0654'},'note-taker'),'hso23e84b065494650970d58d');for(const name of ['./src/common.cjs','./src/manager.cjs','./src/runner.cjs','./src/worker-bridge.cjs','./src/agent-adapters.cjs','./src/project-identity.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,name);assert.equal(require('./src/runner.cjs').agentName,I.agentName);";
 execFileSync(process.execPath,['-e',script],{cwd:process.cwd(),stdio:'pipe'});
});
