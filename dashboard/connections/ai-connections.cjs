'use strict';
const {inspect:inspectNativeRuntime}=require('../../src/runtimes/native-runtime-discovery.cjs');
const openCode=require('../../src/runtimes/opencode.cjs');
const {parseOpenCodeVersion}=require('../../src/runtimes/opencode-executable.cjs');
const {findNativeExecutable}=require('../../src/executable-discovery.cjs');
const common=require('../../src/common.cjs');
const {listCodexModels}=require('./model-catalog.cjs');
const {listOpenCodeModels,listManagedOpenCodeModels}=require('./connection-models.cjs');
const pilot=require('../../src/runtimes/opencode-v2-managed.cjs');

const runtimeIds=Object.freeze(['codex','opencode','copilot']);

function integrationState(output,target) {
  for(const line of String(output).split(/\r?\n/)) {
    if (!line.startsWith(target+': ')) continue;
    const status=line.slice(target.length+2);
    if (status.startsWith('current (')) return 'Installed';
    if (status.startsWith('outdated')) return 'Outdated';
    if (status.startsWith('not installed')) return 'Not installed';
  }
  return 'Unknown';
}

function readiness({id,detected,native,version,integration,models},herdrReachable) {
  if(!detected)return 'cli_missing';
  if(id==='copilot')return 'managed_unavailable';
  if(!native)return 'cli_unverified';
  if(integration==='Not installed')return 'integration_missing';
  if(integration==='Outdated')return 'integration_outdated';
  if(!herdrReachable)return 'herdr_unreachable';
  if(integration!=='Installed')return 'integration_unverified';
  if(id==='opencode'&&!openCode.validVersion(version))return version?.startsWith('2.')?'managed_v2_unverified':'version_unverified';
  if(!models.length)return 'models_unverified';
  return 'ready';
}

async function checkConnections({runtime,projectDir,codex,find=findNativeExecutable,run=common.runCommand,
  roster=common.herdr,catalog=listCodexModels,openCodeCatalog=listOpenCodeModels,platform=process.platform,
  verifyOpenCodeV2=pilot.verifyInstallation,verifyDirectOpenCodeV2=pilot.verifyBinary,directProbeDirectory,managedCatalog=listManagedOpenCodeModels,opencodeReadRoles=[],opencodeRoleModels,opencodeEngineerModel,canRunOpenCodeRead=false,canRunOpenCodeEdit=false,contextProbe=require('../../src/runtimes/opencode-v2-context.cjs').contextProfile}={}) {
  if(runtime!==undefined&&!runtimeIds.includes(runtime))throw new Error('Unknown connection runtime');
  const want=id=>runtime===undefined||runtime===id;
  const windows=platform==='win32';
  const codexDiscovery=want('codex')?inspectNativeRuntime('codex',{platform,find,codex}):{nativePath:null,detected:false};
  const openCodeDiscovery=want('opencode')?inspectNativeRuntime('opencode',{platform,find}):{nativePath:null,detected:false};
  const codexBin=codexDiscovery.nativePath,codexDetected=codexDiscovery.detected;
  const openCodeBin=openCodeDiscovery.nativePath,openCodeDetected=openCodeDiscovery.detected;
  const copilotDetected=want('copilot')&&!!find(windows?['copilot.exe','copilot.cmd']:['copilot']);
  const herdrBin=process.env.HSO_HERDR_BIN||find(windows?['herdr.exe']:['herdr']);
  const attempt=fn=>Promise.resolve().then(fn).catch(()=>null);
  const [integrations,agents,menu,reported,version]=await Promise.all([
    herdrBin?attempt(()=>run(herdrBin,['integration','status'],{cwd:projectDir,timeoutMs:4000})):null,
    herdrBin?attempt(()=>roster(['agent','list'],{timeoutMs:4000})):null,
    codexBin?attempt(()=>catalog({executable:codexBin,cwd:projectDir,includeAccount:true,timeoutMs:6000})):null,
    openCodeDetected?attempt(()=>openCodeCatalog({cwd:projectDir})):null,
    openCodeBin?attempt(()=>run(openCodeBin,['--version'],{cwd:projectDir,timeoutMs:15000})):null
  ]);
  const herdrReachable=Array.isArray(agents?.result?.agents);
  const models=Array.isArray(menu?.models)?menu.models:[];
  const integration=id=>integrationState(integrations,id);
  const providers=[];
  const budgets=async rows=>Promise.all(rows.map(async m=>{
    const engineer=await attempt(()=>contextProbe(m,{role:'engineer'}));
    const reader=await attempt(()=>contextProbe(m,{role:'reader'}));
    return {id:m.id,engineer:engineer?.limit||null,reader:reader?.limit||null,source:engineer?.source||'unverified'};
  }));
  const {fingerprint,nativeStamp}=require('./runtime-binding.cjs');
  const bind=(id,exe,rows)=>{const stamp=nativeStamp(exe);return Object.fromEntries(rows.map(m=>[m.id,fingerprint(id,stamp,m)]).filter(([,value])=>value));};
  if(want('codex'))providers.push({id:'codex',name:'Codex CLI',detected:codexDetected,native:!!codexBin,integration:integration('codex'),codexAccount:menu?.account??'unknown',models,capabilityBindings:bind('codex',codexBin,models)});
  if(want('opencode'))providers.push({id:'opencode',name:'OpenCode CLI',detected:openCodeDetected,native:!!openCodeBin,integration:integration('opencode'),models:Array.isArray(reported)?reported:[],
    version:parseOpenCodeVersion(version)});
  if(want('copilot'))providers.push({id:'copilot',name:'GitHub Copilot CLI',detected:copilotDetected,integration:integration('copilot'),models:[]});
  for(const provider of providers){
    provider.readiness=readiness(provider,herdrReachable);
    if(provider.id!=='opencode'||provider.version!==pilot.VERSION||!windows||provider.readiness!=='managed_v2_unverified')continue;
    const reviewed=await attempt(async()=>{await verifyOpenCodeV2(projectDir,openCodeBin);return true;});
    if(!reviewed)continue;
    const rows=await attempt(managedCatalog);
    if(!Array.isArray(rows)||rows.length===0){
      provider.readiness='managed_v2_model_offline';
      continue;
    }
    provider.pilotModels=rows.map(({id,name})=>({id,name}));
    provider.nativeBudgets=await budgets(rows);
    provider.capabilityBindings=bind('opencode',openCodeBin,rows);
    const available=new Set(provider.pilotModels.map(m=>m.id));
    provider.models=[...provider.models.filter(model=>!available.has(model.id)),...provider.pilotModels];
    provider.pilotRoles=opencodeReadRoles;
    const hasReadyRole=opencodeReadRoles.length>0&&(!opencodeRoleModels||opencodeReadRoles.some(role=>available.has(opencodeRoleModels[role])));
    provider.canRunRead=canRunOpenCodeRead&&hasReadyRole;
    const hasReadyEngineer=available.has(opencodeEngineerModel);
    provider.canRunEdit=canRunOpenCodeEdit&&hasReadyEngineer;
    provider.readiness=hasReadyEngineer?'managed_v2_edit_ready':hasReadyRole?'managed_v2_read_ready':'managed_v2_role_needed';
  }
  const direct=providers.find(p=>p.id==='opencode'&&p.native&&p.version===pilot.VERSION);
  if(direct&&windows&&typeof directProbeDirectory==='string'){
    if(direct.pilotModels?.length){direct.directModels=direct.pilotModels;direct.connectionReady=true;}
    else if(await attempt(async()=>{await verifyDirectOpenCodeV2(directProbeDirectory,openCodeBin);return true;})){
      const reportedLocal=await attempt(managedCatalog);
      if(Array.isArray(reportedLocal)&&reportedLocal.length){
        direct.directModels=reportedLocal.map(({id,name})=>({id,name}));
        direct.nativeBudgets=await budgets(reportedLocal);
        direct.capabilityBindings=bind('opencode',openCodeBin,reportedLocal);
        direct.connectionReady=true;
      }
    }
  }
  return {herdrReachable,models,providers};
}
module.exports={checkConnections,integrationState,runtimeIds};
