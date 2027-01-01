'use strict';
const crypto=require('node:crypto'),c=require('../src/common.cjs');
const themes=new Set(['default','contrast']);
const colorSchemes=new Set(['system','light','dark']);
const palettes=new Set(['indigo','green']);
const defaultNotifications={attention:true,failed:true,completed:false};
const label=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/.test(value)&&value.trim()===value;
const idPattern=/^[a-f0-9]{16}$/;
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fields=(o,names)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(',')===[...names].sort().join(',');
const own=Object.hasOwn;
const missing=()=>Object.assign(new Error('That profile no longer exists.'),{status:404});
function failure(text,status=400){return Object.assign(new Error(text),{status});}
function prefs(state,owner){
 const raw=state.dashboardPreferences?.[owner];
 const theme=themes.has(raw?.theme)?raw.theme:'default';
 const notifications={...defaultNotifications};
 for(const key of Object.keys(notifications))if(typeof raw?.notifications?.[key]==='boolean')notifications[key]=raw.notifications[key];
 const presets=(Array.isArray(raw?.presets)?raw.presets:[]).filter(p=>
  idPattern.test(p?.id||'')&&label(p.label)&&typeof p.model==='string'&&p.model.length<=240&&
  ['codex','opencode'].includes(p.harness)).slice(0,24).map(({id,label,model,harness})=>({id,label,model,harness}));
 const colorScheme=colorSchemes.has(raw?.colorScheme)?raw.colorScheme:'system';
 const palette=palettes.has(raw?.palette)?raw.palette:'indigo';
 return {theme,notifications,presets,colorScheme,palette};
}
function appearance(state,owner){
 const {palette,colorScheme}=prefs(state,owner),current={palette,colorScheme};
 return {...current,revision:digest(current)};
}
function saveAppearance(state,owner,input){
 const current=prefs(state,owner),prior=appearance(state,owner);
 if(!input||prior.revision!==input.revision)throw failure('Appearance changed. Refresh and review again.',409);
 const keys=['revision'];
 if(own(input,'palette'))keys.push('palette');
 if(own(input,'colorScheme'))keys.push('colorScheme');
 if(keys.length<2||!fields(input,keys)||own(input,'palette')&&!palettes.has(input.palette)||
    own(input,'colorScheme')&&!colorSchemes.has(input.colorScheme))throw failure('Choose valid appearance preferences.');
 if(own(input,'palette'))current.palette=input.palette;
 if(own(input,'colorScheme'))current.colorScheme=input.colorScheme;
 state.dashboardPreferences??={};state.dashboardPreferences[owner]=current;
 return appearance(state,owner);
}
function localPreferences(state,owner){
 const {theme,notifications,colorScheme}=prefs(state,owner),current={theme,notifications,colorScheme};
 return {...current,revision:digest(current)};
}
function saveLocalPreferences(state,owner,input){
 const current=localPreferences(state,owner);
 if(!input||current.revision!==input.revision)throw failure('Preferences changed. Refresh and review again.',409);
 const hasScheme=own(input,'colorScheme');
 if(!fields(input,['revision','theme','notifications',...(hasScheme?['colorScheme']:[])])||
    !themes.has(input.theme)||!fields(input.notifications,Object.keys(defaultNotifications))||
    Object.values(input.notifications).some(value=>typeof value!=='boolean')||
    hasScheme&&!colorSchemes.has(input.colorScheme))throw failure('Choose valid dashboard preferences.');
 const previous=state.dashboardPreferences?.[owner];
 state.dashboardPreferences??={};
 state.dashboardPreferences[owner]={
  ...(previous&&typeof previous==='object'&&!Array.isArray(previous)?previous:{}),
  theme:input.theme,notifications:{...input.notifications},
  ...(hasScheme?{colorScheme:input.colorScheme}:{})
 };
 return localPreferences(state,owner);
}
function view(state,owner,cfg){
 const current=prefs(state,owner),ceo=cfg.agents.find(a=>a.role==='ceo');
 return {...current,revision:digest(current),
  ceo:ceo?{label:'CEO',model:ceo.model,harness:ceo.harness||'codex',builtIn:true}:null,
  sources:cfg.agents.filter(a=>a.role!=='ceo'&&['codex','opencode'].includes(a.harness||'codex'))
   .map(a=>({role:a.role,model:a.model,harness:a.harness||'codex'}))};
}
function save(state,owner,action,input,cfg){
 const current=prefs(state,owner);
 if(!input||digest(current)!==input.revision)throw failure('Settings changed. Refresh and review again.',409);
 if(action==='preferences'){
  // The sidebar submits only its own preference. Older forms omit colorScheme.
  const hasScheme=own(input,'colorScheme'),hasPalette=own(input,'palette');
  if(hasPalette&&!palettes.has(input.palette))throw failure('Choose a valid palette.');
  if(hasScheme&&!colorSchemes.has(input.colorScheme))throw failure('Choose a valid color scheme.');
  const partial=['revision',...(hasScheme?['colorScheme']:[]),...(hasPalette?['palette']:[])];
  if(partial.length===1||!fields(input,partial)){
   const keys=['revision','theme','notifications'];
   if(hasScheme)keys.push('colorScheme');
   if(hasPalette)keys.push('palette');
   if(!fields(input,keys)||!themes.has(input.theme)||
     !fields(input.notifications,Object.keys(defaultNotifications))||
     Object.values(input.notifications).some(v=>typeof v!=='boolean'))throw failure('Choose valid dashboard preferences.');
   current.theme=input.theme;
   current.notifications=input.notifications;
  }
  if(hasScheme)current.colorScheme=input.colorScheme;
  if(hasPalette)current.palette=input.palette;
 }else if(action==='preset'){
  const method=input.action;
  if(method==='delete'){
   if(!fields(input,['action','revision','id'])||!idPattern.test(input.id||''))throw failure('Choose a custom profile.');
   if(!current.presets.some(p=>p.id===input.id))throw missing();
   current.presets=current.presets.filter(p=>p.id!==input.id);
  }else{
   const create=method==='create';
   if(!create&&method!=='edit'||!fields(input,['action','revision','label','source',...(create?[]:['id'])])||
     !label(input.label)||typeof input.source!=='string'||!create&&!idPattern.test(input.id||''))
    throw failure('Choose a valid profile name and source agent.');
   if(current.presets.some(p=>p.id!==input.id&&p.label.toLowerCase()===input.label.toLowerCase())||
      input.label.toLowerCase()==='ceo')throw failure('That profile name is already used.');
   const previous=create?null:current.presets.find(p=>p.id===input.id);
   if(!create&&!previous)throw missing();
   if(create&&current.presets.length>=24)throw failure('Keep at most 24 custom profiles.');
   const source=cfg.agents.find(a=>a.role===input.source&&a.role!=='ceo'&&['codex','opencode'].includes(a.harness||'codex'));
   if(!source&&(!previous||input.source!==''))throw failure('Choose a currently configured non-CEO agent.');
   const preset={id:previous?.id||crypto.randomBytes(8).toString('hex'),label:input.label,
    model:source?source.model:previous.model,harness:source?(source.harness||'codex'):previous.harness};
   current.presets=previous?current.presets.map(p=>p.id===previous.id?preset:p):[...current.presets,preset];
  }
 }else throw failure('Unknown settings action.');
 state.dashboardPreferences??={};
 state.dashboardPreferences[owner]=current;
 return view(state,owner,cfg);
}
async function diagnostics(kind){
 if(kind==='doctor'){
  const data=await require('../src/setup/doctor.cjs').check();
  const version=require('../package.json').version;
  let revision='Source revision unavailable';
  try{
   const build=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'../release-build.json'),'utf8'));
   if(build.version===version&&typeof build.revision==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(build.revision))revision=build.revision;
  }catch{/* Source checkouts and earlier packages may lack build metadata. */}
  return {title:'Doctor',rows:[['MultiVision version',version],['Source revision',revision],['Node.js',data.node],['Herdr connection',data.herdr_agents===null||data.herdr_agents===undefined?'Not reachable':'Reachable'],
   ['Project folders',(data.projects||[]).filter(p=>p.exists).length+' / '+(data.projects||[]).length+' found'],
   ['Configured agents',String((data.models||[]).length)]],notes:['Read-only check. No agents were launched.']};
 }
 if(kind!=='preflight')throw failure('Choose Doctor or Preflight.');
 const data=await require('../src/setup/preflight.cjs').check();
 return {title:'Preflight',herdr:{installed:data.herdr_binary_present,reachable:data.herdr_server==='reachable'},rows:[['Herdr CLI',data.herdr_binary_present?'Found':'Missing'],
  ['Herdr server',data.herdr_server==='reachable'?'Reachable':'Not reachable'],
  ...data.harness_binaries.map(r=>[r.harness==='codex'?'Codex CLI':r.harness==='opencode'?'OpenCode CLI':r.harness,r.binary_present?'Found':r.launcher_detected?'Native executable unavailable':'Not installed']),
  ['Project folders',(data.projects||[]).filter(p=>p.exists).length+' / '+(data.projects||[]).length+' found'],
  ['Role instructions',(data.roles||[]).filter(r=>r.instructions==='valid').length+' / '+(data.roles||[]).length+' valid']],
  notes:['Use AI Connections to check available models. Preflight does not start an agent or verify a model response.']};
}
async function cliHooks({find=require('../src/executable-discovery.cjs').findExecutable,
  inspect=require('../src/setup/setup-lifecycle.cjs').inspectCodexConnection,
  run=require('../src/process-command.cjs').runCommand,platform=process.platform}={}) {
 const windows=platform==='win32';
 const codex=!!find(windows?['codex.exe','codex.cmd']:['codex']);
 const opencode=!!find(windows?['opencode.exe','opencode.cmd']:['opencode']);
 const herdr=process.env.HSO_HERDR_BIN||find(windows?['herdr.exe']:['herdr']);
 const {integrationState}=require('./connections/ai-connections.cjs');
 const [own,integrations]=await Promise.all([
  codex&&windows?inspect():{hooks:'unverified',mcp:'unverified'},
  herdr?run(herdr,['integration','status'],{cwd:require('node:os').homedir(),timeoutMs:4000}).catch(()=>null):null
 ]);
 return [
  {id:'codex',detected:codex,hooks:own.hooks,mcp:own.mcp,...(own.source?{source:own.source}:{}),herdr:integrationState(integrations,'codex')},
  {id:'opencode',detected:opencode,hooks:'not_applicable',mcp:'not_applicable',herdr:integrationState(integrations,'opencode')}
 ];
}
module.exports={view,save,appearance,saveAppearance,localPreferences,saveLocalPreferences,diagnostics,cliHooks,failure,fields};
