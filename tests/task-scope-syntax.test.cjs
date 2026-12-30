'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const S=require('../src/tasks/task-scope.cjs');
test('scope normalization retains precise serialized role order and native request shape',()=>{
 const fixtures=[
  [{implementation:true,testing:false,required_roles:['notetaker']},true,['qa','engineer','notetaker'],'{"implementation":true,"testing":false,"required_roles":["engineer","notetaker"],"excluded_roles":["qa"],"qa_test_paths":[]}'],
  [{implementation:true,testing:true,testing_optional:true,directory_work:true,testing_roles:['review-b','review-a'],required_roles:['writer']},true,['writer','review-a','review-b'],'{"implementation":true,"testing":true,"testing_optional":true,"directory_work":true,"testing_roles":["review-a","review-b"],"required_roles":["writer"],"excluded_roles":[],"qa_test_paths":[]}'],
  [{implementation:true,testing:false,opencode_edit:{role:'engineer',version:'2.5.0',model:'localtrial/qwen',paths:['src/z.js','src/a.js']}},true,['engineer','qa'],'{"opencode_edit":{"role":"engineer","paths":["src/a.js","src/z.js"],"version":"2.5.0","model":"localtrial/qwen"},"implementation":true,"testing":false,"required_roles":["engineer"],"excluded_roles":["qa"],"qa_test_paths":[]}'],
  [{implementation:false,testing:false,required_roles:['reader'],opencode_read:{role:'reader',path:'src/file.js',version:'2.5.0'}},false,['reader','qa'],'{"opencode_read":{"role":"reader","path":"src/file.js","version":"2.5.0"},"implementation":false,"testing":false,"required_roles":["reader"],"excluded_roles":["qa"],"qa_test_paths":[]}']
 ];
 for(const [input,edit,roles,expected] of fixtures){const before=JSON.stringify(input);assert.equal(JSON.stringify(S.normalize(input,edit,roles)),expected);assert.equal(JSON.stringify(input),before);}
});
test('path grammar preserves exact safe paths, case-sensitive spelling and rejection of ambiguous Windows names',()=>{
 for(const name of ['README.md','src/a-b_1.js','tests/A.test.js','a'.repeat(240)])assert.equal(S.validRelativeFile(name),true,name);
 for(const name of ['',null,1,'a'.repeat(241),'../README.md','src/../x','src//x','src\\x','/src/x','C:/src/x','src/file:ads','src/NUL.txt','CON','src/LPT9.js','src/COM1','src/x.','src/space name','src/*.js','.git/config','src/./x','src/%2e%2e/x'])assert.equal(S.validRelativeFile(name),false,String(name));
 assert.deepEqual(S.nativeEditPaths({paths:['src/z.js','src/A.js']}),['src/A.js','src/z.js']);
 assert.equal(S.nativeEditPaths({paths:['src/a.js','SRC/A.JS']}),null);
 assert.equal(S.nativeEditPaths({path:'src/a.js',paths:['src/a.js']}),null);
 assert.equal(S.nativeEditPaths({paths:Array.from({length:9},(_,i)=>'src/f'+i+'.js')}),null);
 assert.equal(S.MAX_OPENCODE_EDIT_FILES,8);
});
test('scope syntax rejects unknown and duplicate roles, unapproved edits and invalid independent verifier choices',()=>{
 const b={implementation:true,testing:false};
 for(const [input,edit,known,error] of [
  [{...b,extra:true},true,undefined,/explicit implementation and testing booleans and known fields/],
  [{...b,required_roles:['ceo']},true,undefined,/Invalid required_roles/],
  [{...b,required_roles:['engineer','engineer']},true,undefined,/Duplicate required_roles/],
  [{...b,excluded_roles:['engineer']},true,undefined,/Required role is excluded or unavailable/],
  [b,false,undefined,/allow_file_edits must match/],
  [{...b,testing:true,qa_test_paths:['tests/CON.js']},true,undefined,/qa_test_paths must be distinct/],
  [{...b,testing:true,qa_test_paths:['tests/A.js','tests/a.js']},true,undefined,/qa_test_paths must be distinct/],
  [{...b,testing:true,testing_optional:true,directory_work:true,required_roles:['writer'],testing_roles:['writer','reviewer']},true,undefined,/Invalid independent verification candidates/],
  [{...b,testing:true,testing_role:'reviewer'},true,undefined,/verification specialist must be part/],
  [{...b,opencode_edit:{role:'engineer',version:'2.5.0',model:'constructor/model',path:'src/x'}},true,undefined,/OpenCode 2.5 Engineer requires/],
  [{implementation:false,testing:false,required_roles:['reader'],opencode_read:{role:'reader',path:'../x'}},false,undefined,/safe relative file path/]
 ])assert.throws(()=>S.normalize(input,edit,known),error);
});
test('syntactically valid scope is still rejected when persisted owner authority or verifier binding is missing',()=>{
 const scope=S.normalize({directory_work:true,implementation:true,testing:true,testing_optional:true,testing_roles:['qa','reviewer']},true,['qa','reviewer']);
 assert.throws(()=>S.get({allowFileEdits:true,taskScope:scope}),/owner-approved directory task/);
 assert.throws(()=>S.get({directoryWork:true,allowFileEdits:true,taskScope:scope,directoryCapabilityPlan:{qa:['test'],reviewer:['read']}}),/Invalid pinned independent verification candidate/);
 assert.throws(()=>S.get({directoryWork:true,allowFileEdits:true,taskScope:scope,directoryCapabilityPlan:{qa:['test'],reviewer:['test']},harnessPlan:{qa:'codex',reviewer:'codex'},directoryCheckRole:'other'}),/outside the pinned capability candidates/);
});
test('stateless scope syntax has no authorization, filesystem, state or native adapter dependency',()=>{
 const {spawnSync}=require('node:child_process'),path=require('node:path');
 const script="const assert=require('node:assert/strict');const S=require('./src/tasks/task-scope-syntax.cjs');assert.deepEqual(S.normalize({implementation:true,testing:false},true),{implementation:true,testing:false,required_roles:['engineer'],excluded_roles:[],qa_test_paths:[]});assert(S.validRelativeFile('src/file.js'));assert.equal(S.nativeEditPaths({paths:['a','A']}),null);for(const name of ['./src/common.cjs','./src/tasks/task-team.cjs','./src/tasks/task-scope.cjs','./src/tasks/folder-checkpoint.cjs','./src/project-identity.cjs','./src/runtimes/agent-adapters.cjs','./src/runtimes/opencode.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,'Syntax loaded '+name);const legacy=require('./src/tasks/task-scope.cjs');for(const k of ['normalize','validRelativeFile','nativeEditPaths','MAX_OPENCODE_EDIT_FILES'])assert.equal(legacy[k],S[k],k);assert.equal(S.get,undefined);assert.equal(S.allowed,undefined);";
 const result=spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),encoding:'utf8',windowsHide:true,timeout:10000});
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
});