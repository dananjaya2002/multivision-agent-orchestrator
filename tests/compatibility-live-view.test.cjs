'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {bind,open}=require('../src/setup/compatibility-live-view.cjs');
const id='0123456789',label='mv-codex-batch-'+'a'.repeat(24),binary='C:\\Tools\\herdr.exe',
 socket='C:\\Data\\herdr\\sessions\\'+label+'\\herdr.sock',data='C:\\Data';
const stamp=()=>[binary,'stable'],options={runtime:'codex',batchId:id,data,stamp};
test('live endpoint binding rejects shared or mismatched sessions, wrong binaries and foreign OpenCode roots',()=>{
 const rec={binary,socket,pid:123,session:label};
 assert.ok(bind(rec,options));assert.equal(bind({...rec,socket:'C:\\Data\\herdr\\herdr.sock'},options),null);
 assert.equal(bind({...rec,session:'default'},options),null);assert.equal(bind({...rec,binary:'C:\\Tools\\cmd.exe'},options),null);
 const session='mv-opencode-batch-'+id,ocSocket=data+'\\opencode-compatibility-batch-'+id+'\\herdr-data\\herdr\\sessions\\'+session+'\\herdr.sock';
 assert.ok(bind({...rec,session,socket:ocSocket},{...options,runtime:'opencode'}));
 assert.equal(bind({...rec,session,socket:'C:\\Foreign\\sessions\\'+session+'\\herdr.sock'},{...options,runtime:'opencode'}),null);
});
test('viewer prepares only exact pinned client and rechecks ownership after asynchronous probes',async()=>{
 const binding=bind({binary,socket,pid:123,session:label},options);let live=true,opened=0;
 const opts={platform:'win32',env:{HERDR_SOCKET_PATH:'C:\\default.sock',HERDR_SESSION:'default',HSO_TEST:'sensitive'},stamp,alive:()=>true,
  prepare:async({env})=>{assert.equal(env.HERDR_SOCKET_PATH,socket);assert.equal(env.HERDR_SESSION,undefined);assert.equal(env.HSO_TEST,undefined);return {session:{binary,socket}};},
  launch:async()=>{opened++;return 'opening';}};
 assert.equal((await open(binding,()=>live,opts)).opened,true);
 assert.equal((await open(binding,()=>live,{...opts,prepare:async()=>{live=false;return {session:{binary,socket}};}})).opened,false);
 live=true;
 assert.equal((await open(binding,()=>live,{...opts,prepare:async()=>({session:{binary,socket:'C:\\default.sock'}})})).opened,false);
 assert.equal((await open(binding,()=>live,{...opts,alive:()=>false})).opened,false);
 assert.equal(opened,1);
});
