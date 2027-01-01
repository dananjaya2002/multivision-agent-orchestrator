'use strict';

const {emitKeypressEvents} = require('node:readline');

function formatPlan(summary, {applying=false}={}) {
  const [hooks,mcp] = summary.files;
  const lines = [
    applying?'Codex changes':'MultiVision connection setup',
    '',
    '  '+(mcp.action==='update'?'[Update] Rename the existing connection to MultiVision.':
      mcp.action==='none'?'[OK] MultiVision is already registered in Codex.':'[Add] Register the MultiVision MCP server.'),
    '  '+(hooks.action==='none'?'[OK] Codex session hooks are already set up.':
      hooks.action==='update'?'[Update] Refresh the MultiVision session hooks in Codex.':'[Add] Add MultiVision session hooks.'),
    '',
    'CEO settings and running agents are unchanged.'
  ];
  if (!applying) lines.push('','Preview only. To continue, run: multivision setup connect --apply');
  return lines.join('\n');
}

function formatResult(result) {
  if (result.cancelled) return 'Setup cancelled. Nothing changed.';
  return (result.changed?'MultiVision is now registered in Codex.':'MultiVision is already connected to Codex.')+
    '\nReview any new or changed MultiVision hooks, then open a fresh Codex chat.';
}

async function confirmConnect(input=process.stdin, output=process.stdout, prompt='Apply these changes? [y/N] ') {
  if (input.isTTY!==true || output.isTTY!==true || typeof input.setRawMode!=='function' ||
      input.destroyed || input.readableEnded) throw new Error('Connection setup requires an interactive terminal.');
  const wasRaw = input.isRaw===true, wasFlowing = input.readableFlowing===true;
  if (!wasRaw) input.setRawMode(true);
  emitKeypressEvents(input);
  let finish,onKey;
  try {
    return await new Promise(resolve=>{
      finish = ()=>resolve(false);
      onKey = (_text,key)=>{
        if (!key) return;
        if (key.name==='escape') return finish();
        if (key.meta) return;
        if (key.ctrl) {
          if (key.name==='c' || key.name==='d') finish();
        } else if (key.name==='y') resolve(true);
        else if (['n','return','enter'].includes(key.name)) finish();
      };
      input.on('keypress',onKey);
      input.once('end',finish);
      input.once('close',finish);
      output.write('\n'+prompt);
      input.resume();
    });
  } finally {
    input.removeListener('keypress',onKey);
    input.removeListener('end',finish);
    input.removeListener('close',finish);
    if (!wasRaw && !input.destroyed) input.setRawMode(false);
    if (!wasFlowing) input.pause();
    output.write('\n');
  }
}


const statusLabels={owned:'Owned by MultiVision',absent:'Not configured',partial:'Partially configured',foreign:'Not owned by MultiVision',disabled:'Disabled',unavailable:'Unavailable',unverified:'Unverified',not_checked:'Not checked'};
const statusFiles={'hooks.json':'Codex session hooks','config.toml':'Codex MCP registration','herdr-broker.rules':'Codex broker rules'};
const visible=value=>String(value).replace(/[\x00-\x1f\x7f]/g,char=>JSON.stringify(char).slice(1,-1));
function formatStatus(report) {
  const lines=['MultiVision setup status','Organization configuration: '+(report.config?visible(report.config):'Not initialized'),'',
    'Registered projects: '+report.projects.length];
  if(!report.projects.length)lines.push('  No registered projects.');
  else for(const project of report.projects)lines.push('  '+visible(project.key)+': '+visible(project.path));
  lines.push('','Codex integration');
  for(const file of report.files){
    const name=file.file.split(/[/\\]/).at(-1);
    lines.push('  '+(statusFiles[name]||'Integration file')+': '+(statusLabels[file.state]||'Unverified'),
      '    '+visible(file.file));
  }
  const cleanupLabel=report.cleanupTask==='absent'?'Not installed':statusLabels[report.cleanupTask]||'Unverified';
  lines.push('','Scheduled cleanup: '+cleanupLabel);
  if(report.cleanupTaskReason)lines.push('  '+visible(report.cleanupTaskReason));
  lines.push('','Inspect blockers: multivision setup blockers',
    'Machine-readable output: multivision setup status --json');
  return lines.join('\n');
}

module.exports = {formatPlan,formatResult,confirmConnect,formatStatus};
