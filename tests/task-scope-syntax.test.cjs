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

test('approved root file lists preserve spelling and order, and reject path or metadata ambiguity',()=>{
 const {files}=require('../src/tasks/folder-checkpoint.cjs');
 const input=Object.freeze(['z.html','A.css','a-1.js']);
 for(const existing of [false,true]){
  assert.deepEqual(files(input,{existing}),['A.css','a-1.js','z.html']);
  assert.deepEqual(input,['z.html','A.css','a-1.js']);
  assert.equal(files(Array.from({length:8},(_,i)=>'file'+i+'.txt'),{existing}).length,8);
  const message=existing?'Approve one to eight distinct existing file names at the folder root.':'Approve one to eight distinct new file names at the root of the empty folder.';
  for(const invalid of [undefined,null,'file.txt',[],Array.from({length:9},(_,i)=>'file'+i),['A','a'],['src/a.js'],['src\\a.js'],['../x'],['.git'],['NUL.txt'],['Desktop.INI'],['Thumbs.db'],['a.'],[null]]){
   assert.throws(()=>files(invalid,{existing}),{message});
  }
 }
});
test('worker and OpenCode folder prompts retain bounded file authority and extra runtime exclusions',()=>{
 const {folderFiles,existingFolderPrompt,creationPrompt}=require('../src/runtimes/opencode-v2-managed.cjs');
 const task={allowFileEdits:true,mode:'implementation',checkoutMode:'plain_folder',plainFolderFiles:['z.html','A.css'],goal:'Build a sample.',taskScope:{implementation:true,testing:false}};
 assert.match(S.workerPolicy(task,'engineer'),/^Create only these owner-approved new files: A\.css, z\.html\. Do not make a Git repository, add any other files, or overwrite existing files\./);
 assert.match(S.workerPolicy({...task,plainFolderEdit:true},'engineer'),/^Read or edit only these approved existing files: A\.css, z\.html\. No Git, backups, extra files, commands, or tests\./);
 assert.throws(()=>S.workerPolicy({...task,plainFolderFiles:['src/x']},'engineer'),/distinct new file names/);
 assert.throws(()=>S.workerPolicy({...task,plainFolderEdit:true,plainFolderFiles:['a','A']},'engineer'),/distinct existing file names/);
 const assignment='b'.repeat(24);
 assert.match(creationPrompt(task,assignment),/^Create only: A\.css, z\.html\./);
 assert.match(existingFolderPrompt(task,assignment),/^Edit only these existing files: A\.css, z\.html\./);
 for(const existing of [false,true])for(const name of ['opencode.json','OpenCode.JSONC','CLI.json','AGENTS.md'])assert.throws(()=>folderFiles([name],existing),/settings and instruction files are excluded/);
});

test('root filename normalization stays independent of filesystem checkpoint and native runtime modules',()=>{
 const {execFileSync}=require('node:child_process');
 const script="const assert=require('node:assert/strict');const S=require('./src/tasks/task-scope-syntax.cjs');assert.deepEqual(S.plainFolderFiles(['z.html','A.css']),['A.css','z.html']);for(const name of ['./src/tasks/folder-checkpoint.cjs','./src/tasks/task-scope.cjs','./src/verified-file.cjs','./src/project-identity.cjs','./src/runtimes/opencode-v2-managed.cjs','./src/common.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,name);assert.equal(require('./src/tasks/folder-checkpoint.cjs').files,S.plainFolderFiles);";
 execFileSync(process.execPath,['-e',script],{cwd:process.cwd(),stdio:'pipe'});
});

test('OpenCode-specific file checks can reject an unsafe creation proof without loading the launch adapter',()=>{
 const script=`
 const assert=require('node:assert/strict'),path=require('node:path');
 const syntax=require('./src/tasks/task-scope-syntax.cjs');
 const incoming=['z.html','A.css'];
 assert.deepEqual(syntax.opencodeCreationFiles(incoming),['A.css','z.html']);
 assert.deepEqual(syntax.opencodeFolderFiles(incoming,true),['A.css','z.html']);
 assert.deepEqual(incoming,['z.html','A.css']);
 for(const name of ['opencode.json','OpenCode.JSONC','CLI.json','AGENTS.md'])for(const existing of [true,false])assert.throws(()=>syntax.opencodeFolderFiles([name],existing),/settings and instruction files are excluded/);
 for(const invalid of [[],['a','A'],['sub/file.js'],['NUL.txt'],['desktop.ini'],['../x'],Array.from({length:9},(_,i)=>'file'+i+'.txt')]){
  assert.throws(()=>syntax.opencodeCreationFiles(invalid),/distinct new file names/);
  assert.throws(()=>syntax.opencodeFolderFiles(invalid,true),/distinct existing file names/);
 }
 for(const name of ['./src/tasks/folder-checkpoint.cjs','./src/runtimes/opencode-v2-managed.cjs','./src/common.cjs'])assert.equal(Boolean(require.cache[require.resolve(name)]),false,name);
 const evidence=require('./src/runtimes/opencode-v2-session.cjs');
 assert.equal(evidence.verifyV2FileCreations(null,'ses_fixture',path.resolve('synthetic-uncreated-root'),{newFiles:['AGENTS.md']}),null);
 assert.equal(Boolean(require.cache[require.resolve('./src/runtimes/opencode-v2-managed.cjs')]),false,'evidence invoked launch adapter');
 const legacy=require('./src/runtimes/opencode-v2-managed.cjs');
 assert.equal(legacy.folderFiles,syntax.opencodeFolderFiles);
 assert.equal(legacy.creationFiles,syntax.opencodeCreationFiles);
 `;
 const result=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:require('node:path').resolve(__dirname,'..'),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
