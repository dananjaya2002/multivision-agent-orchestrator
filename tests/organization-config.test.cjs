'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const crypto = require('node:crypto');

test('configuration precedence, validation, lookup and module caching', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'organization fixture '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project = path.join(dir,'project with spaces');
  fs.mkdirSync(project);
  const data = path.join(dir,'data'), explicit = path.join(dir,'explicit.json');
  const root = path.resolve(__dirname,'..');
  const privateConfig = path.join(data,'setup',crypto.createHash('sha256').update(
    process.platform==='win32'?root.toLowerCase():root).digest('hex'),'organization.json');
  fs.mkdirSync(path.dirname(privateConfig),{recursive:true});
  const fixture = {maxActiveSpecialists:2,idleWorkerMinutes:30,agents:[
    {role:'ceo',model:'model',effort:'low'}
  ],projects:[{key:'demo',path:project}]};
  fs.writeFileSync(privateConfig,JSON.stringify(fixture));
  fs.writeFileSync(explicit,JSON.stringify({...fixture,organizationName:'explicit'}));
  const common = path.join(root,'src','common.cjs');
  const script = [
    "const c=require(process.argv[1]);",
    "const adapter=require.resolve('./src/agent-adapters.cjs');",
    "const loadedBefore=!!require.cache[adapter];",
    "const attempt=fn=>{try{return {value:fn()}}catch(e){return {name:e.name,message:e.message,code:e.code||null}}};",
    "const initial=c.CONFIG_PATH; process.env.HSO_CONFIG=process.argv[2];",
    "const same=require(process.argv[1])===c;",
    "console.log(JSON.stringify({initial,same,loadedBefore,loadedAfterEnv:!!require.cache[adapter],",
    "config:attempt(()=>c.config()),project:attempt(()=>c.projectForKey('demo')),",
    "role:attempt(()=>c.roleForName('ceo')),missingProject:attempt(()=>c.projectForKey('missing')),",
    "missingRole:attempt(()=>c.roleForName('missing'))}));"
  ].join('\n');
  const run = env => {
    const child=spawnSync(process.execPath,['-e',script,common,explicit],{cwd:root,env,encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    return JSON.parse(child.stdout);
  };
  const env={...process.env,HSO_DATA_DIR:data};
  delete env.HSO_CONFIG;
  const outside=spawnSync(process.execPath,['-e',
    "const c=require(process.argv[1]); console.log(JSON.stringify(c.projectForKey('demo')))",common],
    {cwd:dir,env,encoding:'utf8'});
  assert.equal(outside.status,0,outside.stderr);
  assert.deepEqual(JSON.parse(outside.stdout),fixture.projects[0]);
  let result=run(env);
  assert.equal(result.initial,privateConfig);
  assert.equal(result.same,true);
  assert.equal(result.loadedBefore,false);
  assert.equal(result.loadedAfterEnv,false);
  assert.deepEqual(result.config.value,fixture);
  assert.deepEqual(result.project.value,fixture.projects[0]);
  assert.deepEqual(result.role.value,fixture.agents[0]);
  assert.equal(result.missingProject.message,'Project key is not allowlisted in organization.json: missing');
  assert.equal(result.missingRole.message,'Missing role config: missing');
  result=run({...env,HSO_CONFIG:explicit});
  assert.equal(result.initial,explicit);
  assert.equal(result.config.value.organizationName,'explicit');
  fs.writeFileSync(explicit,'{"projects":');
  assert.equal(run({...env,HSO_CONFIG:explicit}).config.name,'SyntaxError');
  fs.writeFileSync(explicit,JSON.stringify({...fixture,agents:[],projects:[fixture.projects[0],fixture.projects[0]]}));
  assert.equal(run({...env,HSO_CONFIG:explicit}).config.message,'Duplicate project key');
  fs.writeFileSync(explicit,JSON.stringify({...fixture,agents:[fixture.agents[0],fixture.agents[0]]}));
  assert.equal(run({...env,HSO_CONFIG:explicit}).config.message,'Duplicate role ID');
  fs.writeFileSync(explicit,'{"projects":[],"projects":null,"agents":[]}');
  assert.equal(run({...env,HSO_CONFIG:explicit}).config.message,'Invalid organization.json: projects and agents are required');
  fs.writeFileSync(explicit,JSON.stringify({...fixture,projects:[{key:'demo',path:path.join(dir,'missing')}]}));
  assert.match(run({...env,HSO_CONFIG:explicit}).project.message,/^Project directory does not exist:/);
  fs.writeFileSync(explicit,JSON.stringify({...fixture,idleWorkerMinutes:'30'}));
  assert.equal(run({...env,HSO_CONFIG:explicit}).config.message,'Invalid idleWorkerMinutes');
  fs.unlinkSync(privateConfig);
  assert.equal(run(env).initial,path.join(root,'organization.json'));
});
