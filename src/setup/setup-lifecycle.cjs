'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const connectOutput = require('./connect-output.cjs');
const {execFileSync} = require('node:child_process');
const {randomUUID, createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {OWNER_MCP_NAMES,isOwnerMcpServer}=require('../config/owner-mcp.cjs');
const c = require('../common.cjs');
const root = c.ROOT;
const schedulerFile = path.join(root,'windows','setup-task.cjs');
const schedulerAvailable = () => [schedulerFile,path.join(root,'windows','Cleanup.js')].every(file=>{
  try{return fs.statSync(file).isFile();}catch{return false;}
});
const schedulerUnavailable = 'Scheduled cleanup integration is not included in this build. Use multivision setup connect or setup disconnect for Codex.';
const node = process.execPath;
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const bridge = path.join(root,'src','mcp-server.cjs');
const events = ['SessionStart','SessionEnd'];
const {recordedSessions} = require('./integration-blockers.cjs');
const json = value => JSON.stringify(value,null,2)+'\n';
const samePath = (a,b) => a.toLowerCase() === b.toLowerCase();
const digest = value => value === null ? null : createHash('sha256').update(value).digest('hex');

function windowsFileCommand(command, paths) {
  execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; "+command],{
    env:{...process.env,...paths},stdio:'ignore',windowsHide:true,timeout:10000
  });
}

function prepareBackup(dir) {
  if (process.platform!=='win32') return;
  fs.mkdirSync(path.dirname(dir),{recursive:true});
  windowsFileCommand([
    '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
    '$acl=[Security.AccessControl.DirectorySecurity]::new()',
    '$acl.SetAccessRuleProtection($true,$false)',
    "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
    '[IO.Directory]::CreateDirectory($env:MULTIVISION_BACKUP,$acl) | Out-Null'
  ].join('; '),{MULTIVISION_BACKUP:dir});
}

function regularFile(file) {
  // Check the destination and its parents before touching configuration or backups.
  for (let current=file;;current=path.dirname(current)) {
    try {
      const stat = fs.lstatSync(current);
      if (!(current===file ? stat.isFile() : stat.isDirectory()) ||
          !samePath(fs.realpathSync.native(current),current)) {
        throw new Error('Setup requires an ordinary file in ordinary directories: '+file);
      }
      break;
    } catch (error) {
      if (error.code!=='ENOENT') throw error;
    }
    if (path.dirname(current)===current) break;
  }
  try { return fs.readFileSync(file); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
}

function updateFile(file, before, after) {
  if (digest(regularFile(file))!==digest(before)) throw new Error('Setup file changed: '+file);
  if (after===null) {
    fs.unlinkSync(file);
    return;
  }
  const tmp = file+'.multivision-'+randomUUID()+'.tmp';
  fs.mkdirSync(path.dirname(file),{recursive:true});
  try {
    fs.writeFileSync(tmp,'',{flag:'wx',mode:0o600});
    if (before!==null && process.platform==='win32') {
      windowsFileCommand([
        '$sections=[Security.AccessControl.AccessControlSections]::Access',
        '$source=[IO.File]::GetAccessControl($env:MULTIVISION_TARGET,$sections)',
        '$staged=[IO.File]::GetAccessControl($env:MULTIVISION_STAGE,$sections)',
        '$staged.SetSecurityDescriptorSddlForm($source.GetSecurityDescriptorSddlForm($sections),$sections)',
        '[IO.File]::SetAccessControl($env:MULTIVISION_STAGE,$staged)'
      ].join('; '),{
        MULTIVISION_STAGE:tmp,MULTIVISION_TARGET:file
      });
    }
    fs.writeFileSync(tmp,after,{mode:0o600,flush:true});
    if (digest(regularFile(file))!==digest(before)) throw new Error('Setup file changed: '+file);
    if (before===null) fs.linkSync(tmp,file);
    else fs.renameSync(tmp,file);
  } finally {
    fs.rmSync(tmp,{force:true});
  }
}

async function prepareDashboardConfig() {
  assertOwner();
  const target=c.LOCAL_CONFIG_PATH,source=path.join(root,'organization.json');
  if(process.env.HSO_CONFIG||c.CONFIG_PATH!==source||c.config().useModelOverrides!==true)return false;
  regularFile(target);
  return c.withStateLock(()=>{
    if(regularFile(target)===null){
      // Copy the entire configured organization without changing any roles or projects.
      const before=regularFile(source);
      if(before===null||c.config().useModelOverrides!==true)return false;
      if(!before.equals(regularFile(source)))throw new Error('Organization settings changed during dashboard startup; try again.');
      updateFile(target,null,before);
    }
    return c.selectPrivateConfig();
  });
}

async function prepareProjectlessDashboardConfig({routineCoordination}={}) {
  assertOwner();
  if(process.env.HSO_CONFIG)return false;
  const target=c.LOCAL_CONFIG_PATH;
  return c.withStateLock(()=>{
    if(regularFile(target)===null){
      const existing=require('./config-readiness.cjs').configOrUninitialized(c);
      const settings=existing??defaultOrganization();
      if(settings.projects.length)return false;
      // Only fresh guided setup with an explicit owner answer may choose a new default.
      // Existing configurations and unreviewed dashboard fallback stay unchanged.
      if(!existing&&typeof routineCoordination==='boolean')
        settings.capabilityApprovals=require('../config/capability-approvals.cjs').initialPolicy(routineCoordination);
      settings.useModelOverrides=true;
      updateFile(target,null,Buffer.from(json(settings)));
    }
    return c.selectPrivateConfig();
  });
}

function defaultOrganization(){
  const template=path.join(root,'examples','organization.example.json');
  regularFile(template);
  const settings=require('../config/organization-config.cjs').createOrganizationConfig(template).config();
  settings.projects=[];
  settings.useModelOverrides=true;
  // Starter Product Delivery needs two distinct writers. The documentation
  // agent may write only in the explicitly approved directory workflow.
  const docs=settings.agents.find(agent=>agent.role==='notetaker'&&(agent.harness||'codex')==='codex');
  if(docs)docs.capabilities=['read','edit'];
  return settings;
}

const initUsage = 'Usage: multivision init <project-key> [absolute-project-directory]';

async function chooseInitProject(args, {stdin=process.stdin, stderr=process.stderr}={}) {
  const [key, supplied] = args;
  if (args.length<1 || args.length>2 || !/^[a-z0-9-]{2,40}$/.test(key)) throw new Error(initUsage);
  if (process.env.HSO_CONFIG) throw new Error('HSO_CONFIG already selects an organization file. Clear the override to use init.');

  let directory = supplied;
  if (directory===undefined) {
    if (!stdin.isTTY || !stderr.isTTY) throw new Error(initUsage+'\nPass the absolute project directory when running without an interactive terminal.');
    const answer = await new Promise(resolve=>{
      const rl = readline.createInterface({input:stdin,output:stderr});
      rl.once('SIGINT',()=>rl.close());
      rl.once('close',()=>resolve(null));
      rl.question('Project folder for '+key+' (paste the full path, or Enter to cancel): ',value=>{
        resolve(value.trim());
        rl.close();
      });
    });
    if (!answer) return null;
    directory = /^["']/.test(answer) && answer.at(-1)===answer[0] ? answer.slice(1,-1) : answer;
  }
  const pathError = new Error('Choose an existing project directory below the drive root using its full path.');
  if (!path.isAbsolute(directory) || (process.platform==='win32' && /^[\\/](?![\\/])/.test(directory))) throw pathError;
  let project;
  try {
    project = fs.realpathSync.native(directory);
    if (!fs.statSync(project).isDirectory() || project===path.parse(project).root) throw pathError;
  } catch (error) {
    if (error.code==='ENOENT' || error.code==='ENOTDIR') throw pathError;
    throw error;
  }
  return {key,project};
}

async function init({key,project}) {
  const target=c.LOCAL_CONFIG_PATH;
  if(process.env.HSO_CONFIG)throw new Error('HSO_CONFIG already selects an organization file. Clear the override to use init.');
  const before=regularFile(target);
  if(before!==null){
    const settings=require('../config/organization-config.cjs').createOrganizationConfig(target).config();
    const existing=settings.projects.find(entry=>entry.key===key);
    if(settings.projects.length){
      if(!existing||!samePath(existing.path,project))
        throw new Error('Private organization configuration already exists. Existing projects and settings were preserved.');
      return {config:target,project:key,changed:false};
    }
    await ensureIdle();
    settings.projects=[{key,label:key,path:project}];
    updateFile(target,before,Buffer.from(json(settings)));
  }else{
    const settings=require('./config-readiness.cjs').configOrUninitialized(c)??defaultOrganization();
    await ensureIdle();
    settings.projects=[{key,label:key,path:project}];
    updateFile(target,null,Buffer.from(json(settings)));
  }
  return {config:target,project:key,changed:true};
}

const runningTarget={root,node,bridge};
const legacyHandlerFor = (event,target=runningTarget) => ({
  type:'command',
  command:'"'+target.node+'" "'+path.join(target.root,'src','hook.cjs')+'" '+(event==='SessionStart'?'start':'end'),
  timeout:event==='SessionEnd'?3:15,
  ...(event==='SessionStart'?{additionalContextLimit:1500}:{})
});

function handlerFor(event,target) {
  const handler = legacyHandlerFor(event,target);
  if (process.platform!=='win32') return handler;
  const quoted = value=>"'"+value.replace(/'/g,"''")+"'";
  // Use a pinned, readable command that works under cmd and PowerShell.
  const script = 'Set-Variable ProgressPreference SilentlyContinue;'+
    '[Console]::InputEncoding=[Text.UTF8Encoding]::new();'+
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new();'+
    'Set-Variable OutputEncoding ([Text.UTF8Encoding]::new());'+
    '[Console]::In.ReadToEnd() | & '+quoted(target.node)+' '+quoted(path.join(target.root,'src','hook.cjs'))+
    (event==='SessionStart'?' start':' end');
  return {...handler,command:powershell+' -NoLogo -NoProfile -NonInteractive -Command "'+script+'"'};
}

function hooksPlan(before, remove, target=runningTarget) {
  let settings;
  try { settings = before ? JSON.parse(before.toString('utf8').replace(/^\uFEFF/,'')) : {}; }
  catch { throw new Error('Invalid Codex hooks JSON. No changes applied.'); }
  const object = value => value && typeof value==='object' && !Array.isArray(value);
  if (!object(settings) || (Object.hasOwn(settings,'hooks') && !object(settings.hooks)))
    throw new Error('Invalid Codex hooks configuration.');
  const hooks = settings.hooks || {};
  const counts = [];
  let changed = false;
  for (const event of events) {
    const handler = handlerFor(event,target);
    const groups = Object.hasOwn(hooks,event) ? hooks[event] : [];
    if (!Array.isArray(groups)) throw new Error('Invalid Codex '+event+' hooks.');
    let count = 0, migrated = false;
    const next = [];
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) throw new Error('Invalid Codex '+event+' hook group.');
      const remaining = group.hooks.flatMap(entry=>{
        const current = isDeepStrictEqual(entry,handler);
        if ((current || isDeepStrictEqual(entry,legacyHandlerFor(event,target))) && !Object.hasOwn(group,'matcher')) {
          count++;
          if (!current && !remove) migrated = true;
          return remove ? [] : [handler];
        }
        // Existing legacy wrappers and altered commands require manual review.
        if (/HerdrHook-Session(?:Start|End)|Invoke-MultiVisionHook\.ps1|[\\/]src[\\/]hook\.cjs/i.test(entry?.command||''))
          throw new Error('Setup conflict: existing '+event+' hook has a different definition.');
        return [entry];
      });
      if (remaining.length || remaining.length===group.hooks.length) next.push({...group,hooks:remaining});
    }
    if (count>1) throw new Error('Setup conflict: multiple owned '+event+' hook definitions.');
    counts.push(count);
    if (remove && count) {
      if (next.length) hooks[event] = next;
      else delete hooks[event];
      changed = true;
    } else if (!remove && !count) {
      hooks[event] = [...next,{hooks:[handler]}];
      changed = true;
    } else if (migrated) {
      hooks[event] = next;
      changed = true;
    }
  }
  if (changed) settings.hooks = hooks;
  return {after:changed?Buffer.from(json(settings)):before, state:counts.every(Boolean)?'owned':counts.some(Boolean)?'partial':'absent'};
}

function brokerRules() {
  const broker = path.join(root,'src','worker-bridge.cjs');
  const lines = [
    '# Herdr v4.2 - stable role broker. Do NOT allow arbitrary herdr agent prompt.',
    '# Security relies on reviewed bridge validation and protecting worker-bridge.cjs from untrusted edits.'
  ];
  for (const executable of new Set(['node','node.exe',node])) {
    lines.push('', 'prefix_rule(',
      '    pattern = ['+JSON.stringify(executable)+', '+JSON.stringify(broker)+', ["list", "status", "read", "delegate", "catalog", "request"]],',
      '    decision = "allow",',
      '    justification = "Use only the reviewed Herdr broker, which validates session ownership and assigned roles."',
      ')');
  }
  return Buffer.from(lines.join('\r\n')+'\r\n');
}

const marker = '# MultiVision managed MCP';
const mcpBlockFor = (name,target=runningTarget,legacy=false) => '\n\n'+marker+'\n[mcp_servers.'+name+']\ncommand = '+JSON.stringify(target.node)+
  '\nargs = ['+JSON.stringify(target.bridge)+']\n'+(legacy?'':'tool_timeout_sec = 180\n')+marker+' end\n';
function mcpPlan(before, entries, remove, target=runningTarget) {
  const mcpBlock=mcpBlockFor(OWNER_MCP_NAMES[0],target);
  const input = before?.toString('utf8') || '';
  if (before && !Buffer.from(input).equals(before)) throw new Error('Codex config.toml must use valid UTF-8.');
  const known=OWNER_MCP_NAMES.flatMap(name=>[false,true].map(legacy=>({name,block:mcpBlockFor(name,target,legacy),legacy})))
    .map(row=>({...row,start:input.indexOf(row.block)})).filter(row=>row.start>=0);
  const owned=known[0],visible=entries.filter(row=>isOwnerMcpServer(row.name));
  const remaining=owned?input.slice(0,owned.start)+input.slice(owned.start+owned.block.length):input;
  const transport=visible[0]?.transport;
  const exact=visible.length===1&&visible[0].name===owned?.name&&visible[0].enabled===true&&transport?.type==='stdio'&&
    transport.command===target.node&&isDeepStrictEqual(transport.args,[target.bridge])&&
    !transport.cwd&&!Object.keys(transport.env||{}).length&&!transport.env_vars?.length;
  const reservedTable=/^[ \t]*\[\s*mcp_servers\s*\.\s*["']?(?:multivision|herdr-session)["']?(?=\s*[\].])/mi;
  if(known.length>1||remaining.includes(marker)||reservedTable.test(remaining)||
     (!owned&&visible.length)||(owned&&!exact))
    throw new Error('Setup conflict: the MultiVision MCP registration has a different or ambiguous definition.');
  if(owned){
    const after=remove?Buffer.from(remaining):owned.name===OWNER_MCP_NAMES[0]&&!owned.legacy?before:
      Buffer.from(input.slice(0,owned.start)+mcpBlock+input.slice(owned.start+owned.block.length));
    return {state:'owned',after,registration:owned.name};
  }
  return {state:'absent',after:remove?before:Buffer.from(input+mcpBlock)};
}

function filePlan(file, before, after, state) {
  return {file,before,after,state,changed:digest(before)!==digest(after)};
}

async function plan(context, op) {
  const remove = op==='uninstall'||op==='disconnect';
  const hooks = path.join(context.home,'hooks.json');
  const config = path.join(context.home,'config.toml');
  const ruleFile = path.join(context.home,'rules','herdr-broker.rules');
  const hooksBefore = regularFile(hooks), configBefore = regularFile(config);
  const nextHooks = hooksPlan(hooksBefore,remove);
  const nextMcp = mcpPlan(configBefore,await context.inventory(),remove);
  if(op==='connect'||op==='disconnect'){
    const files=[filePlan(hooks,hooksBefore,nextHooks.after,nextHooks.state),
      filePlan(config,configBefore,nextMcp.after,nextMcp.state)];
    const summary={operation:op,registration:OWNER_MCP_NAMES[0],
      files:files.map(({file,state,changed})=>({file,state,action:changed?(state==='absent'?'create or add':'update'):'none'})),
      cleanupTask:{state:'not_checked',action:'none',reason:'Connection setup does not change the cleanup task or broker rules.'}};
    const revision=digest(JSON.stringify([summary,files.map(file=>digest(file.before))]));
    return {summary,revision,files,task:{state:'not_checked'},taskAction:null,
      allowInactiveEnding:op==='connect'&&(nextMcp.state==='absent'||nextMcp.registration===OWNER_MCP_NAMES[0])};
  }
  const rulesBefore=regularFile(ruleFile);
  const rules = brokerRules();
  if (rulesBefore && !rules.equals(rulesBefore)) throw new Error('Setup conflict: existing broker rule file has a different definition.');
  const task = await context.task('inspect');
  if (task.state==='foreign') throw new Error('Setup conflict: cleanup task has a different definition or no matching ownership receipt. Task left untouched.');
  const files = [
    filePlan(hooks,hooksBefore,nextHooks.after,nextHooks.state),
    filePlan(config,configBefore,nextMcp.after,nextMcp.state),
    filePlan(ruleFile,rulesBefore,remove?null:rules,rulesBefore?'owned':'absent')
  ];
  let taskAction = null;
  if (remove && task.state==='owned') taskAction = 'remove';
  if (!remove && task.state==='absent') taskAction = 'install';
  if (op==='repair' && task.disabled) taskAction = 'enable';
  const describe = files.map(({file,state,changed,after})=>({
    file,state,action:changed?(after===null?'remove':state==='absent'?'create or add':'update'):'none'
  }));
  const project = context.projectRevision?.();
  const summary = {operation:op,config:project?.[0],projects:context.projects?.(),files:describe,
    cleanupTask:{state:task.disabled?'disabled':task.state,action:taskAction||'none',reason:task.reason}};
  const revision = digest(JSON.stringify([summary,files.map(f=>digest(f.before)),task.revision,task.running,project]));
  return {summary,revision,files,task,taskAction};
}

function assertOwner() {
  if (((!process.stdin.isTTY || !process.stdout.isTTY)&&!require('./dashboard-owner-admission.cjs').isAdmittedOwner()) ||
      ['HERDR_ENV','HERDR_PANE_ID','HERDR_WORKSPACE_ID','HERDR_TAB_ID'].some(name=>process.env[name]))
    throw new Error('Setup apply requires an interactive owner terminal outside Herdr.');
}

async function confirm(expected) {
  const rl = readline.createInterface({input:process.stdin,output:process.stdout});
  try {
    return await new Promise(resolve=>{
      rl.once('close',()=>resolve(null));
      rl.once('SIGINT',()=>rl.close());
      rl.question('Type '+expected+' to apply this plan: ',resolve);
    });
  } finally { rl.close(); }
}

async function ensureIdle(allowInactiveEnding=false, deps=c) {
  const recorded = recordedSessions(deps.readState(), pid=>deps.runnerActive(pid));
  if (!recorded) throw new Error('Cannot verify saved MultiVision sessions. Run multivision setup blockers for details.');
  const ending = recorded.filter(entry=>entry.reasons.includes('ending_session')).map(entry=>entry.session);
  const blocked = () => new Error('Finish active MultiVision work before changing the integration. Run multivision setup blockers for details.');
  if (recorded.some(entry=>entry.reasons.some(reason=>reason!=='ending_session'&&reason!=='retained_agent'))) throw blocked();
  if (!ending.length) return;
  if (!allowInactiveEnding || ending.some(session=>!session.endRequestedAt ||
    !Array.isArray(session.tasks) || !session.workers || !session.ceo)) throw blocked();
  // Adding or retaining the canonical owner entry does not replace another
  // integration. Still verify Herdr before proceeding past idle cleanup records.
  const roles = ending.flatMap(session=>[session.ceo,...Object.values(session.workers)])
    .filter(role=>role?.phase!=='exited');
  const unverified = () => new Error('Cannot verify pending MultiVision cleanup; integration left unchanged.');
  const hasId = value=>typeof value==='string' && !!value.trim();
  if (roles.some(role=>!hasId(role?.name) || !hasId(role?.paneId))) throw unverified();
  let agents;
  try {
    agents = (await deps.herdr(['agent','list'],{timeoutMs:5000})).result?.agents;
  } catch {
    throw unverified();
  }
  if (!Array.isArray(agents) || agents.some(agent=>!hasId(agent?.name) || !hasId(agent?.pane_id))) throw unverified();
  if (roles.some(role=>agents.some(agent=>agent.name===role.name || agent.pane_id===role.paneId))) throw blocked();
}

function nativeContext({allowMissingCodex=false}={}) {
  if (process.platform!=='win32') throw new Error('MultiVision setup requires Windows.');
  if (+process.versions.node.split('.')[0]<20) throw new Error('MultiVision requires Node.js 20 or later.');
  if (/["%$!\x60\r\n]/.test(root+node+powershell)) throw new Error('Unsupported Windows installation path.');
  if (/[\s&|<>^()]/.test(powershell)) throw new Error('Unsupported Windows system path for Codex hooks.');
  const home = path.resolve(process.env.CODEX_HOME || path.join(os.homedir(),'.codex'));
  const codex = require('../runtimes/codex-cli.cjs').codexExecutable();
  const receipt = path.join(path.dirname(c.LOCAL_CONFIG_PATH),'cleanup-task.sha256');
  let nativeTask;
  if (!codex&&!allowMissingCodex) throw new Error('The native Codex CLI is unavailable. Run preflight.');
  return {
    home, backupRoot:path.join(path.dirname(c.LOCAL_CONFIG_PATH),'backups'),
    assertOwner, ensureIdle, confirm, confirmConnect:connectOutput.confirmConnect, lock:c.withStateLock,
    write:summary=>console.log(summary.operation==='connect'?connectOutput.formatPlan(summary,{applying:true}):json(summary)),
    projectRevision() {
      const configured = path.resolve(process.env.HSO_CONFIG ||
        (fs.existsSync(c.LOCAL_CONFIG_PATH)?c.LOCAL_CONFIG_PATH:path.join(root,'organization.json')));
      return [configured,digest(regularFile(configured))];
    },
    projects:()=>c.config().projects.map(({key,path})=>({key,path})),
    validateProjects() {
      const {projects} = c.config();
      if (!projects.length) throw new Error('Run init before installing MultiVision.');
      for (const {key} of projects) c.projectForKey(key);
    },
    async inventory() {
      if (!codex) {
        if (regularFile(path.join(home,'hooks.json'))===null&&regularFile(path.join(home,'config.toml'))===null) return [];
        throw new Error('Could not verify the Codex MCP inventory without the native Codex CLI.');
      }
      try {
        const output = await c.runCommand(codex,['mcp','list','--json'],{cwd:os.homedir(),env:{...process.env,CODEX_HOME:home}});
        require('../runtimes/codex-cli.cjs').parseMcpInventory(output);
        return JSON.parse(output);
      } catch { throw new Error('Could not verify the Codex MCP inventory. Check Codex configuration and run setup again.'); }
    },
    async task(action, expected) {
      if (!schedulerAvailable()) {
        if (action==='inspect') return {state:'unavailable',reason:schedulerUnavailable};
        throw new Error(schedulerUnavailable);
      }
      nativeTask ||= require('../../windows/setup-task.cjs').createScheduler({
        root,node,systemRoot:process.env.SystemRoot || 'C:\\Windows',run:c.runCommand
      });
      const before = regularFile(receipt);
      const owned = before?.toString('utf8');
      let result;
      try {
        result = await nativeTask(action,expected,owned);
      } catch (error) {
        const reason = error.category || error.message || 'Windows scheduler unavailable';
        if (action==='inspect') return {state:'unavailable',reason};
        throw new Error('Cleanup task '+action+' unavailable: '+reason);
      }
      if (action==='install') {
        if (!/^[a-f0-9]{64}$/.test(result?.definition||'')) throw new Error('Cleanup task registered without a verified ownership receipt.');
        try { updateFile(receipt,before,Buffer.from(result.definition)); }
        catch { throw new Error('Cleanup task registered but its ownership receipt could not be saved. Review the task manually.'); }
      }
      if (action==='remove' && before!==null) {
        try { updateFile(receipt,before,null); }
        catch { console.error('Cleanup task removed, but its ownership receipt could not be cleared: '+receipt); }
      }
      return result;
    }
  };
}

async function apply(context, op, reviewed, verifyOwner=()=>{}) {
  const changed = reviewed.files.filter(file=>file.changed);
  const backup = path.join(context.backupRoot,randomUUID());
  const metadata = path.join(backup,'plan.json');
  regularFile(metadata);
  prepareBackup(backup);
  const snapshots = changed.map(({file,before,after})=>({
    file, backup:before===null?null:path.basename(file), before:digest(before), after:digest(after)
  }));
  updateFile(metadata,null,Buffer.from(json({operation:op,snapshots,cleanupTask:reviewed.summary.cleanupTask})));
  for (const {file,before} of changed) {
    if (before!==null) updateFile(path.join(backup,path.basename(file)),null,before);
  }
  if (['remove','enable'].includes(reviewed.taskAction) && reviewed.task.xml)
    updateFile(path.join(backup,'cleanup-task.xml'),null,Buffer.from('\uFEFF'+reviewed.task.xml,'utf16le'));
  const written = [];
  try {
    await context.ensureIdle(reviewed.allowInactiveEnding===true);
    verifyOwner();
    for (const file of changed) {
      updateFile(file.file,file.before,file.after);
      written.push(file);
    }
    const {file} = reviewed.files[1];
    const remove = op==='uninstall'||op==='disconnect';
    const mcp = mcpPlan(regularFile(file),await context.inventory(),remove);
    if (mcp.state!==(remove?'absent':'owned')||!remove&&mcp.registration!==OWNER_MCP_NAMES[0]) throw new Error('Could not verify MultiVision registration after changing configuration.');
    for (const {file,after} of reviewed.files) {
      if (digest(regularFile(file))!==digest(after)) throw new Error('Setup file changed: '+file);
    }
    await context.ensureIdle(reviewed.allowInactiveEnding===true);
    if (reviewed.taskAction) await context.task(reviewed.taskAction,reviewed.task.revision);
  } catch (error) {
    const restoreErrors = [];
    for (const file of written.reverse()) {
      try { updateFile(file.file,file.after,file.before); }
      catch { restoreErrors.push(file.file); }
    }
    const details = restoreErrors.length ? ' Review files that could not be restored: '+restoreErrors.join(', ')+'.' : '';
    throw new Error(error.message+'. Backups: '+backup+'.'+details);
  }
  return {changed:true,backup};
}

function nativeFolderContext(cwd) {
  if (process.env.HSO_CONFIG)
    throw new Error('An explicit organization override is selected. No settings were changed.');
  return {cwd,source:c.CONFIG_PATH,target:c.LOCAL_CONFIG_PATH,
    assertOwner,confirmConnect:message=>connectOutput.confirmConnect(process.stdin,process.stdout,message),
    lock:c.withStateLock,write:summary=>console.log(formatFolderRegistration(summary,true))};
}

function folderRegistration(key,context) {
  const identity=require('../project-identity.cjs');
  const folder=require('../tasks/folder-checkpoint.cjs');
  const project=identity.directory(context.cwd);
  if (samePath(project.path,os.homedir())||samePath(project.path,path.parse(project.path).root))
    throw new Error('Choose a dedicated empty project folder.');
  function review(){
    identity.assertDirectory(project,context.cwd);
    if(folder.inspect(project.path).dirty)throw new Error('Register an empty folder for this no-Git workflow.');
    const before=regularFile(context.target);
    const source=before??regularFile(context.source);
    if(!source)throw new Error('Organization settings could not be read.');
    const settings=JSON.parse(source.toString('utf8').replace(/^\uFEFF/,''));
    if(!Array.isArray(settings.projects)||!Array.isArray(settings.agents))
      throw new Error('Invalid organization settings.');
    const matches=settings.projects.filter(p=>p.key===key||samePath(p.path,project.path));
    const same=matches.length===1&&matches[0].key===key&&samePath(matches[0].path,project.path);
    if(matches.length&&!same)throw new Error('That key or folder is already registered under another name.');
    if(!same)settings.projects.push({key,label:key,path:project.path});
    return {key,path:project.path,changed:!same,before,source,after:Buffer.from(json(settings))};
  }
  const plan=review(),view={key,path:plan.path,needed:plan.changed};
  const revision=digest(Buffer.from(JSON.stringify([key,project,digest(plan.before),digest(plan.source)])));
  return {view,revision,apply:async(expected,verifyOwner=()=>{})=>context.lock(()=>{
    context.assertOwner();
    verifyOwner();
    const latest=review();
    if(expected!==revision||!latest.changed||digest(latest.before)!==digest(plan.before)||digest(latest.source)!==digest(plan.source))
      throw new Error('Folder or organization settings changed after review. Preview again.');
    updateFile(context.target,latest.before,latest.after);
    return {...view,needed:false,registered:true};
  })};
}

async function registerFolder(args,context) {
  const [key,flag]=args;
  if (!validFolderKey(key)||args.length>2||flag!==undefined&&flag!=='--apply')
    throw new Error('Usage: multivision setup register-folder <project-key> [--apply]');
  context ||= nativeFolderContext(process.cwd());
  const {view,revision,apply}=folderRegistration(key,context);
  if(flag!=='--apply')return view;
  context.assertOwner();
  if(!view.needed)return view;
  context.write(view);
  if(await context.confirmConnect('Register this folder? [y/N] ')!==true)return {...view,cancelled:true};
  return apply(revision);
}

const validFolderKey=key=>typeof key==='string'&&/^[a-z0-9-]{2,40}$/.test(key);

function previewFolderRegistration(key,folder,context=nativeFolderContext(folder)) {
  context.assertOwner();
  if(!validFolderKey(key))throw new Error('Enter a project key using 2 to 40 lowercase letters, digits, or hyphens.');
  const {view,revision}=folderRegistration(key,context);
  return {view,revision};
}

function applyFolderRegistration(key,folder,revision,verifyOwner,context=nativeFolderContext(folder)) {
  context.assertOwner();
  if(!validFolderKey(key))throw new Error('Enter a project key using 2 to 40 lowercase letters, digits, or hyphens.');
  return folderRegistration(key,context).apply(revision,verifyOwner);
}

function formatFolderRegistration({key,path:folder,needed,cancelled,registered},reviewing=false) {
  if(cancelled)return 'Folder registration cancelled. Nothing changed.';
  if(registered)return 'Registered '+key+' with MultiVision. No Git repository was created.';
  if(!needed)return 'This folder is already registered as '+key+'. No changes needed.';
  const safePath=String(folder).replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,'?');
  return 'MultiVision folder registration\n\n  Project: '+key+'\n  Folder: '+safePath+
    '\n\nAdds this folder to MultiVision settings only. No Git or file changes.'+
    (reviewing?'':'\nPreview only. Add --apply to register it.');
}

async function run(op,args,context) {
  if(op==='setup'&&args.length===1&&args[0]==='blockers'){
    let state;
    try{state=c.readState();}catch{}
    return require('./integration-blockers.cjs').summarize(state,{ownerId:c.localOwnerId(),runnerActive:c.runnerActive,
      processInventory:()=>process.platform==='win32'?require('./package-process-inventory.cjs').packageProcessInventory(root):null});
  }
  if(op==='setup'&&args[0]==='register-folder')return registerFolder(args.slice(1),context);
  if (op==='init') {
    if (process.platform!=='win32') throw new Error('MultiVision setup requires Windows.');
    if (process.env.HERDR_ENV || process.env.HERDR_PANE_ID) throw new Error('Run init outside Herdr.');
    const project = await chooseInitProject(args,context);
    if (!project) return {changed:false,cancelled:true};
    return c.withStateLock(()=>init(project));
  }
  const status = op==='setup' && args.length===1 && args[0]==='status';
  const connect = op==='setup' && args[0]==='connect' &&
    (args.length===1 || args.length===2 && args[1]==='--apply');
  const disconnect = op==='setup' && args[0]==='disconnect' &&
    (args.length===1 || args.length===2 && args[1]==='--apply');
  const applying = connect||disconnect?args.length===2:args.length===1&&args[0]==='--apply';
  if (op==='setup' ? !status&&!connect&&!disconnect : args.length&&!applying)
    throw new Error('Usage: multivision setup status | setup blockers | setup connect [--apply] | setup disconnect [--apply] | install|repair|uninstall [--apply]');
  if (!context && !schedulerAvailable()) {
    if (['install','repair','uninstall'].includes(op)) throw new Error(schedulerUnavailable);
    if (status) {
      const {summary}=await plan(nativeContext(),'connect');
      const organization=require('./config-readiness.cjs').configOrUninitialized(c);
      return {config:organization?c.CONFIG_PATH:null,projects:(organization?.projects||[]).map(({key,path})=>({key,path})),
        files:summary.files.map(({file,state})=>({file,state})),cleanupTask:'unavailable',cleanupTaskReason:schedulerUnavailable};
    }
  }
  context ||= nativeContext();
  const operation = status?'status':connect?'connect':disconnect?'disconnect':op;
  const reviewed = await plan(context,operation);
  if (status) return {config:reviewed.summary.config,projects:reviewed.summary.projects,
    files:reviewed.summary.files.map(({file,state})=>({file,state})),cleanupTask:reviewed.summary.cleanupTask.state,
    cleanupTaskReason:reviewed.task.reason};
  if (!applying) return reviewed.summary;
  if (reviewed.task.state==='unavailable') throw new Error('Cleanup task check unavailable: '+reviewed.task.reason);
  context.assertOwner();
  if (!reviewed.files.some(file=>file.changed) && !reviewed.taskAction) return {changed:false};
  if (reviewed.taskAction==='remove' && reviewed.task.running) throw new Error('Wait for the cleanup task to finish.');
  if (operation==='install'||operation==='repair') context.validateProjects?.();
  await context.ensureIdle(reviewed.allowInactiveEnding===true);
  context.write(reviewed.summary);
  if (connect) {
    if (await context.confirmConnect()!==true) return {changed:false,cancelled:true};
  } else {
    const expected = operation.toUpperCase()+' MULTIVISION '+reviewed.revision.slice(0,12);
    if (await context.confirm(expected)!==expected) throw new Error('Setup cancelled.');
  }
  return commitReviewed(context,operation,reviewed.revision);
}

async function commitReviewed(context,operation,revision,verifyOwner=()=>{}) {
  const commit = async ()=>{
    verifyOwner();
    const rechecked = await plan(context,operation);
    if (rechecked.task.state==='unavailable') throw new Error('Cleanup task check unavailable: '+rechecked.task.reason);
    if (rechecked.revision!==revision) throw new Error('Setup changed after review. Preview a fresh plan.');
    if (operation==='install'||operation==='repair') context.validateProjects?.();
    verifyOwner();
    if (!rechecked.files.some(file=>file.changed) && !rechecked.taskAction) return {changed:false};
    return apply(context,operation,rechecked,verifyOwner);
  };
  return context.lock ? context.lock(commit) : commit();
}

async function previewCodexConnection(context=nativeContext()) {
  context.assertOwner();
  const {summary,revision}=await plan(context,'connect');
  return {summary,revision};
}

function applyCodexConnection(revision,verifyOwner,context=nativeContext()) {
  context.assertOwner();
  return commitReviewed(context,'connect',revision,verifyOwner);
}

async function previewCodexDisconnection(context=nativeContext()) {
  context.assertOwner();
  const {summary,revision}=await plan(context,'disconnect');
  return {summary,revision};
}

async function previewCodexDisconnectionForPackageRemoval(context=nativeContext({allowMissingCodex:true})) {
  return previewCodexDisconnection(context);
}

async function verifyCodexReadyForPackageRemoval(context=nativeContext({allowMissingCodex:true})) {
  const {summary}=await previewCodexDisconnection(context);
  return summary.files.every(file=>file.state==='absent');
}

function applyCodexDisconnection(revision,verifyOwner,context=nativeContext()) {
  context.assertOwner();
  return commitReviewed(context,'disconnect',revision,verifyOwner);
}

function installedConnectionTarget(){
  if(process.platform!=='win32'||!process.env.LOCALAPPDATA)return null;
  const base=path.join(process.env.LOCALAPPDATA,'Programs','MultiVision CLI');
  const root=path.join(base,'app'),node=path.join(base,'runtime','node.exe');
  const bridge=path.join(root,'src','mcp-server.cjs');
  try{
    return [node,bridge,path.join(root,'src','hook.cjs')].every(file=>fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())?
      {root,node,bridge}:null;
  }catch{return null;}
}

async function inspectCodexConnection(context) {
  const native=context===undefined;
  try { context ||= nativeContext(); }
  catch { return {hooks:'unverified',mcp:'unverified'}; }
  const installed=native?installedConnectionTarget():context.installedTarget;
  const source=installed&&samePath(installed.root,root)&&samePath(installed.node,node)?'installed':installed?'other':'local';
  function state(check,before){
    try{
      const result=check(runningTarget);
      return result.state==='owned'&&digest(result.after)!==digest(before)?'outdated':result.state;
    }catch{
      if(installed&&source==='other')try{
        const result=check(installed);
        if(result.state==='owned'&&digest(result.after)===digest(before))return 'installed_copy';
      }catch{ /* An unknown or mixed definition still requires manual review. */ }
      return 'review';
    }
  }
  let hooks='unverified',mcp='unverified';
  try {
    const before=regularFile(path.join(context.home,'hooks.json'));
    hooks=state(target=>hooksPlan(before,false,target),before);
  } catch { hooks='review'; }
  try {
    const before=regularFile(path.join(context.home,'config.toml'));
    const visible=await context.inventory();
    try { mcp=state(target=>mcpPlan(before,visible,false,target),before); }
    catch { mcp='review'; }
  } catch { /* Do not infer missing registration from a failed inventory. */ }
  return {hooks,mcp,source};
}
module.exports = {run,schedulerAvailable,prepareDashboardConfig,prepareProjectlessDashboardConfig,ensureIdle,formatFolderRegistration,inspectCodexConnection,previewCodexConnection,applyCodexConnection,
  previewCodexDisconnection,previewCodexDisconnectionForPackageRemoval,applyCodexDisconnection,verifyCodexReadyForPackageRemoval,previewFolderRegistration,applyFolderRegistration};
