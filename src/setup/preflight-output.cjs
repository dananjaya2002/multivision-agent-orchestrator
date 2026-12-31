'use strict';

// Values from the local configuration should not be able to control the terminal.
const singleLine=value=>String(value??'').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,'?');
const runtimeName=id=>({codex:'Codex',opencode:'OpenCode',copilot:'Copilot'})[id]||singleLine(id);
const roleName=id=>({ceo:'CEO',cto:'CTO',qa:'QA',devops:'DevOps',notetaker:'Note-taker'})[id]||
 singleLine(id).replace(/^[a-z]/,first=>first.toUpperCase());

const checkLine=(ok,label,color)=>{
 const badge=ok?'[OK]':'[!]';
 const mark=color?(ok?'\x1b[32m':'\x1b[33m')+badge+'\x1b[0m':badge;
 return '  '+mark+(ok?' ':'  ')+label;
};
const nodeLines=(report,color)=>{
 const label='Node.js: '+singleLine(report.node),policy=report.node_compatibility;
 if(!policy)return ['  '+label];
 if(policy.status==='supported')return [checkLine(true,label,color)];
 return [checkLine(false,label,color),'       '+singleLine(policy.message)];
};
const modelName=id=>id==='choose-with-codex'?'Choose a model':singleLine(id)||'runtime default';

const serverLabel=report=>report.herdr_server==='reachable'?'reachable':
 report.server_error_category==='permission_boundary'?'unreachable (permission boundary)':'unreachable';

function formatHeading(title,status,section){
 return [singleLine(title),'Status: '+singleLine(status),'',singleLine(section)];
}

const binaryLabel=runtime=>runtime.binary_present?'found':runtime.launcher_detected?'launcher found, native executable unavailable':'not found';
function formatPreflight(report,{color=false,title='MultiVision preflight'}={}){
 if(report.config_status==='not_initialized')return [
  ...formatHeading(title,'Not initialized','Runtime'),
  ...nodeLines(report,color),
  '  Herdr CLI: '+(report.herdr_binary_present?'found':'not found'),
  ...report.harness_binaries.map(runtime=>'  '+runtimeName(runtime.harness)+' CLI: '+binaryLabel(runtime)),
  '  Herdr server: '+serverLabel(report),'',singleLine(report.next_step)
 ].join('\n');
 const passed=report.readiness==='basic_checks_pass';
 const issues=[];
 const lines=formatHeading(title,passed?'Basic checks passed':'Attention required','Runtime');
 const check=(ok,label)=>lines.push(checkLine(ok,label,color));

 lines.push(...nodeLines(report,color));
 if(report.node_compatibility&&!report.node_compatibility.can_continue)
  issues.push('Run multivision init in a fresh terminal after updating Node.js.');
 check(report.herdr_binary_present,'Herdr CLI: '+(report.herdr_binary_present?'found':'not found'));
 if(!report.herdr_binary_present)issues.push('Install Herdr or check that its launcher is on PATH.');
 const reachable=report.herdr_server==='reachable',permission=report.server_error_category==='permission_boundary';
 check(reachable,'Herdr server: '+serverLabel(report));
 if(!reachable&&report.herdr_binary_present)issues.push(permission
  ?'Run preflight from the same Windows account that started Herdr.'
  :'Open Herdr, leave it running, and then run preflight again.');
 for(const runtime of report.harness_binaries){
  const name=runtimeName(runtime.harness);
  check(runtime.binary_present,name+' CLI: '+binaryLabel(runtime));
  if(!runtime.binary_present)issues.push(runtime.launcher_detected?'Repair the '+name+' CLI installation so its native executable is available.':'Check that the '+name+' launcher is on PATH.');
 }

 const missing=report.projects.filter(project=>!project.exists);
 const invalid=report.roles.filter(role=>role.instructions!=='valid');
 lines.push('','Configuration','  File: '+singleLine(report.config));
 check(!missing.length,'Project folders: '+(report.projects.length-missing.length)+'/'+report.projects.length+' found');
 if(missing.length)issues.push('Check the configured paths for: '+missing.map(project=>singleLine(project.key)).join(', ')+'.');
 check(!invalid.length,'Role instructions: '+(report.roles.length-invalid.length)+'/'+report.roles.length+' valid');
 if(invalid.length)issues.push('Review the role instructions for: '+invalid.map(role=>roleName(role.role)).join(', ')+'.');
 lines.push('  Specialist limit: '+singleLine(report.specialist_limit),'','Configured roles (model access not verified)');
 for(const role of report.roles){
  lines.push('  '+roleName(role.role)+': '+(role.harness?runtimeName(role.harness)+' / ':'')+modelName(role.model));
 }
 if(issues.length)lines.push('','What to check next',...issues.map(item=>'  - '+item));
 return lines.join('\n');
}

function formatDoctor(report,{color=false}={}){
 const lines=[formatPreflight(report,{title:'MultiVision doctor',color}),'','Installation'];
 if(report.build?.version)lines.push('  Version: '+singleLine(report.build.version));
 if(report.build?.setupId)lines.push('  Setup ID: '+singleLine(report.build.setupId));
 if(report.build?.revision)lines.push('  Source revision: '+singleLine(report.build.revision));
 lines.push('  Data: '+singleLine(report.data));
 return lines.join('\n');
}

module.exports={formatPreflight,formatDoctor,formatHeading,singleLine};
