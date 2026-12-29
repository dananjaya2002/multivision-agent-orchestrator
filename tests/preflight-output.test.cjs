'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const {formatPreflight,formatDoctor}=require('../src/setup/preflight-output.cjs');
const {assessNodeVersion}=require('../src/setup/node-version-policy.cjs');

const report={
 node:'v24.16.0',node_compatibility:assessNodeVersion('v24.16.0'),config:'C:\\Work\\Demo\\organization.json',role_count:3,specialist_limit:2,
 projects:[{key:'demo',exists:true}],
 roles:[
  {role:'ceo',instructions:'valid',model:'configured-model',harness:'codex',entitlement:'not_verified'},
  {role:'notetaker',instructions:'valid',model:'local-model',harness:'opencode',entitlement:'not_verified'},
  {role:'qa',instructions:'valid',model:'choose-with-codex',harness:'codex',entitlement:'not_verified'}
 ],
 agent_adapters:[{harness:'codex',launch:true}],
 harness_binaries:[{harness:'codex',binary_present:true},{harness:'opencode',binary_present:true}],
 codex_binary_present:true,herdr_binary_present:true,herdr_server:'reachable',server_error_category:null,
 readiness:'basic_checks_pass',unverified:['Model/provider entitlement','Live CEO and specialist delegation']
};

test('preflight report leads with status and separates configured models from verified checks',()=>{
 const out=formatPreflight(report);
 for(const label of ['Status: Basic checks passed','Herdr server: reachable','Project folders: 1/1 found',
  'Role instructions: 3/3 valid','CEO: Codex / configured-model','Note-taker: OpenCode / local-model',
  'QA: Codex / Choose a model','Configured roles (model access not verified)'])assert.ok(out.includes(label),label);
 assert.match(out,/\[OK\] Node\.js: v24\.16\.0/);
 assert.doesNotMatch(out,/What to check next|agent_adapters|Still to verify live|Live CEO and specialist delegation|choose-with-codex|newer Node\.js/);
});

test('both text diagnostics suppress optional warnings on Node 24 and newer, retaining old or unknown version cautions',()=>{
 for(const format of [formatPreflight,formatDoctor]){
  for(const config_status of [undefined,'not_initialized']){
   for(const [node,warning] of [
    ['v24.16.0',false],['v24.24.0',false],['v25.1.0',false],['v26.15.1',false],
    ['v24.24.0-rc.1',true],['v22.14.0',true],['v23.0.0',true],['v20.20.2',true],['not a version',true]
   ]){
    const policy=assessNodeVersion(node);
    const text=format({...report,config_status,node,node_compatibility:policy,readiness:policy.can_continue?'basic_checks_pass':'attention_required'});
    assert.ok(text.includes((warning?'[!]  ':'[OK] ')+'Node.js: '+node),node);
    assert.equal(text.includes(policy.message),warning,node);
    if(!policy.can_continue&&config_status!=='not_initialized')assert.match(text,/Run multivision init in a fresh terminal after updating Node\.js/);
   }
  }
 }
});

test('preflight reports failures and next steps without terminal control sequences',()=>{
 const out=formatPreflight({...report,readiness:'attention_required',herdr_server:'unreachable',server_error_category:'permission_boundary',
  config:'C:\\Demo\x1b[2J\norganization.json',projects:[{key:'demo',exists:false}],
  roles:[{role:'qa',instructions:'missing_or_invalid',model:'x'}]
 });
 for(const label of ['Status: Attention required','permission boundary','same Windows account',
  'Project folders: 0/1 found','configured paths for: demo','Role instructions: 0/1 valid','role instructions for: QA'])
  assert.ok(out.includes(label),label);
 assert.ok(!out.includes('\x1b'));
 assert.match(out,/C:\\Demo\?\[2J\?organization\.json/);
});

test('color highlights the status badge only and preserves readable plain text',()=>{
 const withColor=formatPreflight(report,{color:true});
 assert.ok(withColor.includes('\x1b[32m[OK]\x1b[0m Herdr CLI: found'));
 const issue=formatPreflight({...report,herdr_server:'unreachable',readiness:'attention_required'},{color:true});
 assert.ok(issue.includes('\x1b[33m[!]\x1b[0m  Herdr server: unreachable'));
 assert.equal(withColor.replace(/\x1b\[\d+m/g,''),formatPreflight(report));
});

test('CLI defaults to text in a terminal and preserves JSON for pipes and --json',t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mv preflight output '));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const preload=path.join(tmp,'preload.cjs'),cli=require.resolve('../src/cli.cjs');
 const checker=require.resolve('../src/setup/preflight.cjs');
 fs.writeFileSync(preload,
  'require('+JSON.stringify(checker)+').check=async()=>JSON.parse(process.env.MV_PREFLIGHT_FIXTURE);'+
  'Object.defineProperty(process.stdout,"isTTY",{value:process.env.MV_TEST_TTY==="1"});process.stdout.hasColors=()=>process.env.MV_TEST_COLORS!=="0";');
 const invoke=(tty,overrides={},...args)=>spawnSync(process.execPath,['--require',preload,cli,'preflight',...args],{
  cwd:tmp,encoding:'utf8',env:{...process.env,HSO_DATA_DIR:path.join(tmp,'data'),MV_TEST_TTY:tty?'1':'0',MV_PREFLIGHT_FIXTURE:JSON.stringify(report),NO_COLOR:'',TERM:'xterm',...overrides}
 });
 for(const [tty,args,text,color,overrides] of [
  [true,[],true,true,{}],[false,[],false,false,{}],[true,['--json'],false,false,{}],
  [false,['--text'],true,false,{}],[true,[],true,false,{NO_COLOR:'1'}],
  [true,[],true,false,{TERM:'dumb'}],[true,[],true,false,{MV_TEST_COLORS:'0'}]
 ]){
  const result=invoke(tty,overrides,...args);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,(text?formatPreflight(report,{color}):JSON.stringify(report,null,2))+'\n');
 }
 const invalid=invoke(true,{},'--text','--json');
 assert.equal(invalid.status,1);
 assert.match(invalid.stderr,/preflight \[--json \| --text\]/);
});

test('doctor terminal presents configured checks and build identity; pipe and --json retain legacy JSON',t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'mv doctor output '));
 t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const preload=path.join(tmp,'preload.cjs'),cli=require.resolve('../src/cli.cjs');
 const doctor=require.resolve('../src/setup/doctor.cjs'),version=require.resolve('../src/setup/version.cjs');
 const legacy={node:report.node,node_compatibility:report.node_compatibility,config:report.config,data:'C:/Demo/data',projects:report.projects,models:report.roles.map(({role,model})=>({role,model})),maxSpecialists:2,herdr_server:'reachable'};
 const build={version:'1.0.9',setupId:'testsetup',revision:'a'.repeat(40)};
 fs.writeFileSync(preload,
  'require('+JSON.stringify(doctor)+').check=async(options)=>JSON.parse(options?.text?process.env.MV_DOCTOR_TEXT:process.env.MV_DOCTOR_JSON);'+
  'require('+JSON.stringify(version)+').buildDetails=()=>JSON.parse(process.env.MV_BUILD);'+
  'Object.defineProperty(process.stdout,"isTTY",{value:process.env.MV_TEST_TTY==="1"});process.stdout.hasColors=()=>true;');
 const invoke=(tty,overrides={},...flags)=>spawnSync(process.execPath,['--require',preload,cli,'doctor',...flags],{
  cwd:tmp,encoding:'utf8',env:{...process.env,HSO_DATA_DIR:path.join(tmp,'data'),MV_TEST_TTY:tty?'1':'0',
   MV_DOCTOR_TEXT:JSON.stringify({...report,data:legacy.data}),MV_DOCTOR_JSON:JSON.stringify(legacy),
   MV_BUILD:JSON.stringify(build),NO_COLOR:'',TERM:'xterm',...overrides}
 });
 const out=invoke(true);
 assert.equal(out.status,0,out.stderr);
 assert.match(out.stdout,/^MultiVision doctor/);
 for(const text of ['Status: Basic checks passed','Version: 1.0.9','Setup ID: testsetup','Source revision:', 'Herdr server: reachable','Data: C:/Demo/data','QA: Codex / Choose a model','Configured roles (model access not verified)'])assert.ok(out.stdout.includes(text),text);
 assert.match(out.stdout,/\x1b\[32m\[OK\]/);
 assert.doesNotMatch(out.stdout,/Still to verify live|Live CEO and specialist delegation|choose-with-codex|newer Node\.js/);
 const plain=invoke(false,{},'--text');
 assert.equal(plain.status,0,plain.stderr);
 assert.doesNotMatch(plain.stdout,/\x1b/);
 assert.match(plain.stdout,/^MultiVision doctor/);
 assert.doesNotMatch(invoke(true,{NO_COLOR:'1'}).stdout,/\x1b/);
 for(const result of [invoke(false),invoke(true,{},'--json')]){
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{...legacy,build});
 }
 const invalid=invoke(true,{},'--text','--json');
 assert.equal(invalid.status,1);
 assert.match(invalid.stderr,/doctor/);
});
