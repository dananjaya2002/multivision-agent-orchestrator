'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process'),path=require('node:path');
const auth=require('../src/client-auth.cjs');

test('all reserved local-client namespace spellings stay out of the ordinary hook flow, even malformed ones',()=>{
 for(const id of ['hso_client_','hso_client_short','hso_client_'+'a'.repeat(32),'hso_client_'+'A'.repeat(32),'hso_client_'+ '0'.repeat(33),'hso_client_!'])assert.equal(auth.reserved(id),true);
 for(const id of [null,undefined,42,{},'Hso_client_'+'a'.repeat(32),'prefix_hso_client_short','ordinary-chat-fixture'])assert.equal(auth.reserved(id),false);
 const state={sessions:{}};
 for(const id of ['hso_client_short','hso_client_'+'A'.repeat(32),'hso_client_'+'0'.repeat(33)])assert.throws(()=>auth.authenticate({id,tokenHash:'b'.repeat(64)},state),/Invalid local MCP client binding/);
 assert.throws(()=>auth.authenticate({id:'hso_client_'+'a'.repeat(32),tokenHash:'b'.repeat(64)},state),/not enrolled/);
});

test('client ID classification is independent of credential operations and configuration',()=>{
 const script=`
 const assert=require('node:assert/strict');
 const i=require('./src/session-identity.cjs');
 assert.equal(i.CLIENT_PREFIX,'hso_client_');
 assert.equal(i.reservedClientId('hso_client_short'),true);
 assert.equal(i.validClientId('hso_client_'+'a'.repeat(32)),true);
 assert.equal(i.validClientId('hso_client_short'),false);
 assert.equal(i.validClientId('hso_client_'+'A'.repeat(32)),false);
 assert.equal(i.reservedClientId('Hso_client_short'),false);
 for(const name of ['./src/client-auth.cjs','./src/common.cjs','./src/project-identity.cjs','./src/manager.cjs','./src/state-repository.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'ID classification loaded '+name);
 assert.equal(require('./src/client-auth.cjs').reserved,i.reservedClientId);
 `;
 const result=cp.spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
