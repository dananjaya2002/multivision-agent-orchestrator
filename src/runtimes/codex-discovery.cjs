'use strict';
// Local, read-only discovery. Never creates threads, runs a model, or returns auth data.
const { spawn } = require('node:child_process');
const { codexExecutable } = require('./codex-cli.cjs');

function listCodexModels({ executable = codexExecutable(), launch = spawn, timeoutMs = 8000, cwd, includeAccount = false } = {}) {
  if (!executable) return Promise.reject(new Error('Codex CLI executable not found'));
  return new Promise((resolve, reject) => {
    const child = launch(executable, ['app-server'], { windowsHide: true, cwd, stdio: ['pipe','pipe','ignore'] });
    const models = new Map();
    const cursors = new Set();
    let account='unknown', accountDone=!includeAccount, catalogDone=false;
    let nextCatalogId=2,pendingCatalogId=null;
    let buffer = '', size = 0, stage = 0, finished = false;
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill();
      if (error) reject(error);
      else resolve(includeAccount ? {models:[...models.values()],account} : [...models.values()]);
    };
    const timer = setTimeout(() => finish(new Error('Model catalog timed out')), timeoutMs);
    const send = message => child.stdin.write(JSON.stringify({ jsonrpc:'2.0', ...message })+'\n');
    const next = cursor => {
      const id=nextCatalogId;nextCatalogId=id===2?4:id+1; // 3 is reserved for the one account read.
      pendingCatalogId=id;
      send({ id,method:'model/list',params:{ limit:100,includeHidden:false,...(cursor ? {cursor} : {}) } });
    };
    const fail = () => finish(new Error('Codex CLI model catalog unavailable'));
    child.on('error',fail);
    child.on('close',fail);
    child.stdin.on('error',fail);
    child.stdout.on('error',fail);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      size += Buffer.byteLength(chunk);
      if (size > 2_000_000) return fail();
      buffer += chunk;
      for (let end; !finished && (end=buffer.indexOf('\n')) !== -1;) {
        const line = buffer.slice(0,end).trim();
        buffer = buffer.slice(end+1);
        if (!line) continue;
        let msg;
        try { msg=JSON.parse(line); } catch { return fail(); }
        if (msg?.id === 1 && stage === 0) {
          if (!msg.result || msg.error) return fail();
          stage = 1;
          send({method:'initialized'});
          if (includeAccount) send({id:3,method:'account/read',params:{refreshToken:false}});
          next();
        } else if (msg?.id === 3 && stage === 1 && includeAccount && !accountDone) {
          if (!msg.error && msg.result?.account) account='connected';
          else if (!msg.error && msg.result?.requiresOpenaiAuth===true) account='sign_in_required';
          accountDone=true;
          if (catalogDone) finish();
        } else if (pendingCatalogId!==null && msg?.id===pendingCatalogId && stage===1 && !catalogDone) {
          pendingCatalogId=null;
          if (msg.error || !Array.isArray(msg.result?.data)) return fail();
          for (const entry of msg.result.data) {
            const id = entry?.model || entry?.id;
            if (entry?.hidden || typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,160}$/.test(id) || models.has(id)) continue;
            const name = typeof entry.displayName==='string' ? entry.displayName.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,160) : '';
            const reported = Array.isArray(entry.supportedReasoningEfforts) ? entry.supportedReasoningEfforts : [];
            const efforts = [...new Set(reported.map(item=>item?.reasoningEffort).filter(value=>['low','medium','high','xhigh'].includes(value)))];
            const defaultEffort = efforts.includes(entry.defaultReasoningEffort) ? entry.defaultReasoningEffort : null;
            models.set(id,{ id,name:name||id,efforts,defaultEffort });
          }
          const cursor = msg.result.nextCursor;
          if (cursor == null) { catalogDone=true; if (accountDone) finish(); continue; }
          if (typeof cursor !== 'string' || !cursor || cursor.length > 1024 || cursors.has(cursor) || cursors.size >= 4) return fail();
          cursors.add(cursor);
          next(cursor);
        }
      }
    });
    send({ id:1,method:'initialize',params:{ clientInfo:{ name:'herdr_dashboard', title:'Herdr Dashboard', version:'0.1.0' } } });
  });
}
module.exports = { listCodexModels };
