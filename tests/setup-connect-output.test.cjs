'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {PassThrough} = require('node:stream');
const {formatPlan,formatResult,confirmConnect} = require('../src/setup/connect-output.cjs');

test('connect shows the scope and next action, not raw JSON or paths', () => {
  const plan={files:[{action:'create or add',file:'PRIVATE'},{action:'update',file:'PRIVATE'}]};
  const preview=formatPlan(plan);
  assert.match(preview,/Rename the existing connection to MultiVision/);
  assert.match(preview,/session hooks/);
  assert.match(preview,/CEO settings and running agents are unchanged/);
  assert.match(preview,/Preview only[\s\S]*setup connect --apply/);
  assert.doesNotMatch(preview,/PRIVATE|\{/);
  assert.doesNotMatch(formatPlan(plan,{applying:true}),/Preview only/);
  assert.match(formatResult({changed:false,cancelled:true}),/Nothing changed/);
  assert.match(formatResult({changed:true}),/fresh Codex chat/);
});

test('one key confirms or cancels, and restores the terminal', {timeout:5000}, async () => {
  for (const [key,expected] of [['y',true],['Y',true],['n',false],['\r',false],['\x03',false],['\x04',false],['\x1b',false],[null,false]]) {
    const input=new PassThrough(), output=new PassThrough();
    let prompt='';
    input.isTTY=output.isTTY=true;
    input.setRawMode=value=>{input.isRaw=value;};
    output.on('data',chunk=>{prompt+=chunk;});
    const app=confirmConnect(input,output);
    if(key===null)input.end();
    else input.write(key);
    assert.equal(await app,expected);
    assert.match(prompt,/Apply these changes\? \[y\/N\]/);
    if (!input.destroyed) assert.equal(input.isRaw,false);
    assert.equal(input.listenerCount('keypress'),0);
  }
});

test('a pipe cannot approve connection setup', async () => {
  await assert.rejects(confirmConnect(new PassThrough(),new PassThrough()),/interactive/);
});
