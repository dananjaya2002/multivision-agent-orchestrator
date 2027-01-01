'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {isProtectedMcpServer,selectedProtectedMcp}=require('./owner-mcp.cjs');
const {harnessId,assertAdapterContract}=require('../runtimes/runtime-policy.cjs');

// The resolver comes from trusted composition, never organization JSON or a task.
function createOrganizationReader(configPath,resolveAdapter) {
  if(typeof resolveAdapter!=='function')throw new Error('A trusted runtime resolver is required');
function config() {
  const c = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (!Array.isArray(c.projects) || !Array.isArray(c.agents)) throw new Error('Invalid organization.json: projects and agents are required');
  if(Object.hasOwn(c,'capabilityApprovals'))require('./capability-approvals.cjs').validate(c.capabilityApprovals);
  c.maxActiveSpecialists=require('./specialist-capacity.cjs').configuredLimit(c);
  c.idleWorkerMinutes=require('./idle-worker-timeout.cjs').configuredMinutes(c);
  if(c.agentStartupTimeoutMs!==undefined&&(!Number.isInteger(c.agentStartupTimeoutMs)||c.agentStartupTimeoutMs<=3000||c.agentStartupTimeoutMs>300000))throw new Error('agentStartupTimeoutMs must be an integer greater than 3000 and at most 300000');
  for (const a of c.agents) {
    if(typeof a.role!=='string'||!/^[a-z][a-z0-9_-]{0,23}$/.test(a.role))throw new Error('Invalid role ID');
    if(c.agents.filter(x=>x.role===a.role).length!==1)throw new Error('Duplicate role ID');
    require('./capability-policy.cjs').capabilitiesFor(a);
    const id=harnessId(a.harness);
    const adapter=assertAdapterContract(resolveAdapter(a.harness),id);
    if(a.ceoBrokerMcp!==undefined&&(typeof a.ceoBrokerMcp!=='boolean'||
       a.ceoBrokerMcp&&(a.role!=='ceo'||adapter.id!=='codex'&&!require('../runtimes/runtime-policy.cjs').configuredOpenCodeCoordinator(a))))
      throw new Error('ceoBrokerMcp requires Codex CEO or the narrowly reviewed OpenCode CEO lane');
    if(a.ceoBrokerRoutineApprovals!==undefined&&(typeof a.ceoBrokerRoutineApprovals!=='boolean'||
       a.ceoBrokerRoutineApprovals&&(a.role!=='ceo'||adapter.id!=='codex')))
      throw new Error('ceoBrokerRoutineApprovals is a boolean opt-in for the Codex CEO only');
    const protectedSelection=selectedProtectedMcp(a.mcpServers);
    if(protectedSelection)
      throw new Error(protectedSelection+' is reserved for '+(protectedSelection==='multivision_ceo'?'the task-scoped CEO broker':'MultiVision owner or internal runtime tools'));
    // An exact private fixed-check overlay is not a supported normal OpenCode QA assignment.
    if(adapter.validateRole&&!(adapter.id==='opencode'&&a.role==='qa'&&
       adapter.validateFixedQaOverlay?.(a,c,configPath)))adapter.validateRole(a);
    if(a.instructions!==undefined && (typeof a.instructions!=='string'||!a.instructions||path.isAbsolute(a.instructions)||a.instructions.replaceAll(String.fromCharCode(92),'/').split('/').includes('..')))throw new Error('Instructions must stay within roles directory');
    if(a.mcpSelectionOnly!==undefined && typeof a.mcpSelectionOnly!=='boolean')throw new Error('Invalid MCP selection mode');
    const scopedMcp=require('./mcp-tool-policy.cjs').validateSelection(a);
    if(a.mcpSelectionOnly===true && (!a.mcpServers || Object.entries(a.mcpServers).some(([name,value])=>value!==true&&!(value===false&&(isProtectedMcpServer(name)||scopedMcp?.profile.tools.length===0&&name===scopedMcp.server)))))throw new Error('Invalid selected MCP servers');
    if(a.mcpServers && (typeof a.mcpServers!=='object'||Array.isArray(a.mcpServers)||Object.entries(a.mcpServers).some(([k,v])=>!/^[a-zA-Z0-9_-]+$/.test(k)||typeof v!=='boolean')))throw new Error('Invalid MCP server settings');
    if(a.appsEnabled!==undefined&&typeof a.appsEnabled!=='boolean')throw new Error('appsEnabled must be boolean for '+a.role);
    if (adapter.id==='codex'&&!/^[A-Za-z0-9._-]+$/.test(a.model)) throw new Error('Invalid model slug for '+a.role);
    if (!['low','medium','high','xhigh'].includes(a.effort)) throw new Error('Invalid reasoning effort for '+a.role);
  }
  for (const p of c.projects) { if (!/^[a-z0-9-]{2,40}$/.test(p.key) || !p.path || !(path.isAbsolute(p.path) || path.win32.isAbsolute(p.path))) throw new Error('Invalid project entry: '+JSON.stringify(p)); }
  if(new Set(c.projects.map(p=>p.key)).size!==c.projects.length)throw new Error('Duplicate project key');
  return c;
}
function projectForKey(key) {const p = config().projects.find(p => p.key === key); if (!p) throw new Error('Project key is not allowlisted in organization.json: '+key); if (!fs.existsSync(p.path)||!fs.statSync(p.path).isDirectory()) throw new Error('Project directory does not exist: '+p.path); return p;}
function roleForName(role) { const a=config().agents.find(x => x.role===role); if (!a) throw new Error('Missing role config: '+role); return a; }
  return {config,projectForKey,roleForName};
}

module.exports = {createOrganizationReader};
